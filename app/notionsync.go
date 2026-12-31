package main

// Two-way sync between the journal and one database in a Notion page that the user picked, with one
// row per day. Each computer remembers for every day what the page holds, both as Notion returned it
// and in Dayfolio's words. A side counts as changed only when it differs from its own memory, so
// Notion's rewriting of Markdown never goes back and forth. Removing a page or emptying a day never
// removes anything on the other side.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const notionDB = "Dayfolio 연구 일지"
const notionViewName = "Dayfolio 동기화용"
const notionSchema = `CREATE TABLE ("제목" TITLE, "날짜" DATE, "프로젝트" MULTI_SELECT(), "수정 시각" LAST_EDITED_TIME)`

// For when Notion refuses the multi-select column: the text still syncs.
const notionSchemaPlain = `CREATE TABLE ("제목" TITLE, "날짜" DATE, "수정 시각" LAST_EDITED_TIME)`

// NotionSync is this computer's setting and memory, in notion-sync.json.
type NotionSync struct {
	On       bool
	Page     string // the page the user picked
	Database string // the database's address, for the user
	Source   string // its data source
	Days     map[string]noteDay
}

// noteRow is a row as last read.
type noteRow struct {
	Page   string // Notion's content then
	Edited string // its "수정 시각" then
	Read   time.Time
}

// noteDay is the row a day is written to.
type noteDay struct {
	URL string
	noteRow
	Text     dayText   // what the page holds, in Dayfolio's words
	Projects []Project // the row's names, with the ID of the project each one stands for
	Emptied  bool      // the day was emptied here; the page keeps what it had
	Refused  []string  // project names that Notion would not take
	// What was being written when no reading of the page followed, kept from before the request.
	Sent *dayText
	// Other rows of the same date. They are only read.
	Extra map[string]noteRow
}

type noting struct {
	round       sync.Mutex // one exchange with Notion at a time
	timer       *time.Timer
	own         bool // the exchange itself is changing the journal
	busy        bool
	tried, last time.Time
	err, note   string
	// The call in progress, so that locking need not wait for a slow answer.
	stop    sync.Mutex
	cancel  context.CancelFunc
	locking bool
}

// interrupt ends the call in progress and refuses new ones until the returned function runs.
func (n *noting) interrupt() (done func()) {
	n.stop.Lock()
	defer n.stop.Unlock()
	n.locking = true
	if n.cancel != nil {
		n.cancel()
	}
	return func() {
		n.stop.Lock()
		defer n.stop.Unlock()
		n.locking = false
	}
}

const notionDelay = 10 * time.Second

func (db *Store) saveNotionSync() error { return saveConfig(db.path("notion-sync.json"), db.mirror) }

// notionSoon collects the saves of the next seconds into one exchange. The caller holds the journal lock.
func (db *Store) notionSoon() {
	if db.mirror.On && !db.noting.own && db.noting.timer == nil {
		db.noting.timer = time.AfterFunc(notionDelay, func() { _ = db.notionNow(context.Background()) })
	}
}

// notionLook runs when the window comes to the front.
func (db *Store) notionLook() {
	db.Lock()
	defer db.Unlock()
	if db.mirror.On && time.Since(db.noting.tried) > 30*time.Second {
		go db.notionNow(context.Background())
	}
}

// notionInfo is what the window shows. The caller holds the journal lock.
func (db *Store) notionInfo() Obj {
	last := ""
	if !db.noting.last.IsZero() {
		last = db.noting.last.Format(time.RFC3339)
	}
	return Obj{"on": db.mirror.On, "busy": db.noting.busy, "page": db.mirror.Page, "url": db.mirror.Database, "error": db.noting.err, "note": db.noting.note, "last": last}
}

// notionCall is the only way the exchange reaches Notion, so that the lock stops it at once.
func (db *Store) notionCall(ctx context.Context, name string, args Obj) (string, error) {
	db.extMu.RLock()
	defer db.extMu.RUnlock()
	if personalLocked(db.root) {
		return "", lockMessage
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	db.noting.stop.Lock()
	db.noting.cancel = cancel
	locking := db.noting.locking
	db.noting.stop.Unlock()
	if locking {
		return "", lockMessage
	}
	out, e := db.notionTool(ctx, name, args)
	db.noting.stop.Lock()
	defer db.noting.stop.Unlock()
	db.noting.cancel = nil
	if e != nil && db.noting.locking {
		e = lockMessage
	}
	return out, e
}

type notePage struct {
	content            string
	truncated, unknown bool
}

func (db *Store) notionRead(ctx context.Context, id string) (notePage, error) {
	out, e := db.notionCall(ctx, "notion-fetch", Obj{"id": id})
	if e != nil {
		return notePage{}, e
	}
	var r struct {
		Text      string
		Truncated bool
		Unknown   int `json:"unknown_block_count"`
	}
	if json.Unmarshal([]byte(out), &r) != nil || r.Text == "" {
		return notePage{}, errors.New("Notion 페이지 본문을 읽을 수 없습니다")
	}
	if trashedTag.MatchString(r.Text) {
		return notePage{}, errors.New("Notion 페이지가 휴지통에 있습니다")
	}
	p := notePage{truncated: r.Truncated, unknown: r.Unknown > 0 || strings.Contains(r.Text, "<unknown ")}
	_, body, ok := strings.Cut(r.Text, "<content>")
	end := strings.LastIndex(body, "</content>")
	if ok && end >= 0 {
		p.content = strings.TrimSuffix(strings.TrimPrefix(body[:end], "\n"), "\n")
	} else if !strings.Contains(r.Text, "<blank-page>") {
		// Taking this for an empty page could write over what is there.
		return notePage{}, errors.New("Notion 페이지 본문을 읽을 수 없습니다")
	}
	return p, nil
}

var (
	childDB     = regexp.MustCompile(`<database\b([^>]*)>\s*` + notionDB + `\s*</database>`)
	childAttr   = regexp.MustCompile(`\s(url|data-source-url)="\{*([^"{}]+)\}*"`)
	dataSource  = regexp.MustCompile(`collection://[0-9a-zA-Z-]+`)
	viewAddress = regexp.MustCompile(`view://[0-9a-zA-Z-]+`)
	viewEntry   = regexp.MustCompile(`<view url="\{*(view://[0-9a-zA-Z-]+)\}*">\s*(\{.*\})`)
	dbAddress   = regexp.MustCompile(`(?:database-url|<database url)=\\?"\{*(https://[^"{}\\]+)`)
)

// How Notion words that a database cannot be had any more, unlike a failure that passes.
var goneText = regexp.MustCompile(`(?i)not[ _-]?found|could not find|does not exist|no such|deleted|archived|in (the )?trash|no access|permission|restricted`)

// Notion goes on answering for what is in its trash, and only says so in the first tag.
var trashedTag = regexp.MustCompile(`^[^<]*<(?:page|database)\b[^>]*\sdeleted>`)

var errTrashed = errors.New("Notion의 ‘" + notionDB + "’ 데이터베이스가 휴지통에 있습니다. Notion에서 되살리거나, 연동을 껐다 켜서 새로 만드세요")

// notionOn finds the database in the picked page, or creates it, and starts syncing.
func (db *Store) notionOn(ctx context.Context) error {
	db.noting.round.Lock()
	defer db.noting.round.Unlock()
	l, _ := db.linked("notion")
	db.Lock()
	page, was := pageID(db.p.Notion), db.mirror
	db.Unlock()
	if l.Method != "oauth" {
		return errors.New("먼저 ‘Notion 연결’로 로그인하세요")
	}
	if page == "" {
		return errors.New("Notion 페이지를 골라 주세요")
	}
	n := was
	found := false
	if was.Page == page && was.Source != "" {
		// Turning it on again continues with the same database.
		_, e := db.notionRows(ctx, was)
		if no := toolRefused(""); e != nil && !errors.Is(e, errTrashed) && !(errors.As(e, &no) && goneText.MatchString(string(no))) {
			// Looking further could end in a second database with the whole journal.
			return e
		}
		found = e == nil
	}
	if !found {
		parent, e := db.notionRead(ctx, page)
		if e != nil {
			return e
		}
		n = NotionSync{Page: page}
		if m := childDB.FindStringSubmatch(parent.content); m != nil {
			// Another computer, or a try whose answer got lost, made it already.
			attr := map[string]string{}
			for _, a := range childAttr.FindAllStringSubmatch(m[1], -1) {
				attr[a[1]] = a[2]
			}
			n.Database, n.Source = attr["url"], dataSource.FindString(attr["data-source-url"])
			if n.Source == "" {
				out, e := db.notionCall(ctx, "notion-fetch", Obj{"id": n.Database})
				if e != nil {
					return e
				}
				n.Source = dataSource.FindString(out)
			}
		} else if parent.truncated {
			return errors.New("페이지가 너무 커서 이미 만든 데이터베이스가 있는지 확인할 수 없습니다. 빈 페이지를 새로 골라 주세요")
		} else {
			args := Obj{"parent": Obj{"page_id": page}, "title": notionDB, "is_inline": false, "schema": notionSchema}
			out, e := db.notionCall(ctx, "notion-create-database", args)
			if no := toolRefused(""); errors.As(e, &no) {
				args["schema"] = notionSchemaPlain
				out, e = db.notionCall(ctx, "notion-create-database", args)
			}
			if e != nil {
				return fmt.Errorf("Notion에 데이터베이스를 만들지 못했습니다. %w", e)
			}
			n.Source = dataSource.FindString(out)
			if m := dbAddress.FindStringSubmatch(out); m != nil {
				n.Database = m[1]
			}
		}
		if n.Source == "" || n.Database == "" {
			return errors.New("Notion 데이터베이스를 확인할 수 없습니다")
		}
		if n.Source == was.Source {
			n.Days = was.Days
		}
	}
	db.Lock()
	defer db.Unlock()
	// The journal as it was before anything from Notion came in.
	before, _ := json.Marshal(db.s)
	if e := atom(db.path("history", "before-notion-"+time.Now().Format("20060102-150405")+".json"), before); e != nil {
		return e
	}
	n.On = true
	n.Days = maps.Clone(n.Days)
	for d, m := range n.Days {
		m.Refused = nil // try the projects again
		n.Days[d] = m
	}
	db.mirror, db.noting.err, db.noting.note, db.noting.last = n, "", "", time.Time{}
	return db.saveNotionSync()
}

// notionOff keeps both sides as they are. The caller holds the journal lock.
func (db *Store) notionOff() error {
	db.mirror.On = false
	db.noting.err, db.noting.note = "", ""
	return db.saveNotionSync()
}

// remoteRow is a row of the database.
type remoteRow struct {
	url, date, edited string
	projects          []string
}

// notionRows reads every row that has a date. It asks through a view, because Notion answers the other
// queries only about ten times an hour without a paid plan. The view is Dayfolio's own, because a filter
// in one of the user's would hide days.
func (db *Store) notionRows(ctx context.Context, n NotionSync) ([]remoteRow, error) {
	text, e := db.notionCall(ctx, "notion-fetch", Obj{"id": n.Database})
	if e != nil {
		return nil, e
	}
	var home struct{ Text string }
	_ = json.Unmarshal([]byte(text), &home)
	if trashedTag.MatchString(home.Text) {
		return nil, errTrashed
	}
	view := ""
	for _, m := range viewEntry.FindAllStringSubmatch(home.Text, -1) {
		var v struct{ Name string }
		if view == "" && json.Unmarshal([]byte(m[2]), &v) == nil && v.Name == notionViewName {
			view = m[1]
		}
	}
	if view == "" {
		if text, e = db.notionCall(ctx, "notion-create-view", Obj{"database_id": n.Database, "data_source_id": n.Source, "name": notionViewName, "type": "table"}); e != nil {
			return nil, fmt.Errorf("Notion 데이터베이스에 보기를 만들지 못했습니다. %w", e)
		}
		if view = viewAddress.FindString(text); view == "" {
			return nil, errors.New("Notion 데이터베이스의 보기를 확인할 수 없습니다")
		}
	}
	out, seen, args := []remoteRow{}, map[string]bool{}, Obj{"mode": "view", "view_url": view, "page_size": 100}
	for {
		text, e := db.notionCall(ctx, "notion-query-data-sources", Obj{"data": args})
		if e != nil {
			return nil, e
		}
		var r struct {
			Results []map[string]any
			More    bool   `json:"has_more"`
			Next    string `json:"next_cursor"`
		}
		if json.Unmarshal([]byte(text), &r) != nil || r.Results == nil {
			return nil, errors.New("Notion 데이터베이스의 답을 읽을 수 없습니다")
		}
		for _, m := range r.Results {
			row := remoteRow{}
			row.url, _ = m["url"].(string)
			id := pageID(row.url)
			if id == "" {
				return nil, errors.New("Notion 데이터베이스의 답에 페이지 주소가 없습니다")
			}
			// A row without a date still says whether it holds a time.
			if _, ok := m["date:날짜:is_datetime"]; !ok {
				return nil, errors.New("Notion 데이터베이스에 ‘날짜’ 열이 없습니다")
			}
			date, _ := m["date:날짜:start"].(string)
			if len(date) < 10 || !validDate(date[:10]) || seen[id] {
				continue
			}
			seen[id], row.date = true, date[:10]
			row.edited, _ = m["수정 시각"].(string)
			switch v := m["프로젝트"].(type) {
			case []any:
				for _, x := range v {
					if s, ok := x.(string); ok {
						row.projects = append(row.projects, s)
					}
				}
			case string:
				if json.Unmarshal([]byte(v), &row.projects) != nil && v != "" {
					row.projects = strings.Split(v, ",")
				}
			}
			out = append(out, row)
		}
		if !r.More {
			break
		}
		if r.Next == "" || r.Next == args["start_cursor"] {
			return nil, errors.New("Notion 데이터베이스의 다음 부분을 읽을 수 없습니다")
		}
		args["start_cursor"] = r.Next
	}
	slices.SortFunc(out, func(a, b remoteRow) int { return strings.Compare(a.url, b.url) })
	return out, nil
}

// optionName is a project as a multi-select option, which cannot hold a comma.
func optionName(s string) string { return strings.TrimSpace(strings.ReplaceAll(s, ",", "·")) }

func projectNames(ids []string, projects []Project) []string {
	out := []string{}
	for _, p := range projects {
		if slices.Contains(ids, p.ID) {
			out = append(out, optionName(p.Name))
		}
	}
	return out
}

func sameNames(a, b []string) bool {
	a, b = slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b))
	return slices.Equal(slices.Compact(a), slices.Compact(b))
}

// dayLines is what the page of a day should hold.
func dayLines(s State, v Entry) (t dayText) {
	t[noteWork], t[noteLearn] = lines(v.Work), lines(v.Learn)
	for _, x := range v.Tasks {
		if strings.TrimSpace(x.Text) != "" {
			t[noteTasks] = append(t[noteTasks], taskText(x))
		}
	}
	one := strings.NewReplacer("\n", " ", "\r", " ")
	for _, l := range v.Lectures {
		t[3] = append(t[3], strings.TrimRight("- ["+one.Replace(l.Title)+"]("+l.URL+") "+one.Replace(l.Progress), " "))
	}
	for _, f := range v.Files {
		t[4] = append(t[4], "- "+f.Name)
	}
	for _, x := range s.extras(v) {
		t[noteExtra] = append(append(t[noteExtra], "### "+x.Title), lines(x.Text)...)
	}
	return t
}

// known lists the row's projects that are Dayfolio's, under the names they have now.
func (m noteDay) known(projects []Project) (now []string, renamed map[string]string) {
	renamed = map[string]string{}
	for _, x := range m.Projects {
		if i := slices.IndexFunc(projects, func(p Project) bool { return p.ID == x.ID }); i >= 0 {
			now = append(now, optionName(projects[i].Name))
			renamed[x.Name] = optionName(projects[i].Name)
		}
	}
	return now, renamed
}

// changedHere reports that the day differs from what its page holds.
func (m noteDay) changedHere(v Entry, j State) bool {
	text, projects := dayLines(j, v), j.Projects
	for i := range text {
		if !slices.Equal(text[i], m.Text[i]) {
			return true
		}
	}
	// A renamed or deleted project leaves its old name on the row.
	was := []string{}
	for _, x := range m.Projects {
		if x.ID != "" {
			was = append(was, x.Name)
		}
	}
	now := projectNames(v.Projects, projects)
	return !sameNames(now, was) && (m.Refused == nil || !sameNames(now, m.Refused))
}

// unread reports that the row may have changed since it was read. "수정 시각" counts whole minutes, so
// an edit just after the reading can carry the same one.
func (m noteRow) unread(edited string) bool {
	at, e := time.Parse(time.RFC3339, edited)
	return e != nil || edited != m.Edited || m.Read.Sub(at) < 2*time.Minute
}

func mergeSection(i int, base, local, remote []string) []string {
	if i == noteTasks {
		text := func(t string) string { return t[min(len(t), 6):] }
		return mergeList(base, local, remote, text)
	}
	return lines(mergeText(strings.Join(base, "\n"), strings.Join(local, "\n"), strings.Join(remote, "\n")))
}

// joinSection merges two texts that have no common start, as when another computer wrote the page.
func joinSection(i int, local, remote []string) []string {
	if i == noteTasks {
		// A task on both sides keeps the check mark of this computer.
		return mergeSection(i, nil, remote, local)
	}
	return mergeSection(i, nil, local, remote)
}

// addLines adds to mine what a further row of the date newly says. Nothing is ever removed for it,
// so a copied row that is being cleared for another day cannot empty this one.
func addLines(i int, before, mine, after []string) []string {
	key := func(list []string) []string {
		out := make([]string, len(list))
		for j, l := range list {
			if i == noteTasks {
				l = l[min(len(l), 6):]
			}
			out[j] = l
		}
		return lineKeys(out)
	}
	out, code, was, have := slices.Clone(mine), fenced(after), key(before), key(mine)
	for a, b := 0, 0; a < len(after); a = b {
		for b = a + 1; b < len(after) && code[a] && code[b]; b++ {
		}
		// A code block comes whole.
		if part := key(after[a:b]); strings.Join(part, "") != "" && !hasLines(was, part) && !hasLines(have, part) {
			out = append(out, after[a:b]...)
		}
	}
	return out
}

// shows reports that the page reads as what was being written, however Notion rewrote it.
func shows(is [len(noteHeads)]section, before, sent dayText) bool {
	for i := range noteHeads {
		got, want := is[i].plain, sent[i]
		if i >= noteTwoWay {
			got = is[i].only(slices.Concat(before[i], sent[i])).plain
			got, want = slices.Sorted(slices.Values(got)), slices.Sorted(slices.Values(want))
		}
		if !sameLines(lineKeys(got), lineKeys(want)) {
			return false
		}
	}
	return true
}

// readBack is what to remember after writing sent over before. When the reading is cut off or holds
// lines from neither, somebody typed in between: what was sent stays the base, so that the next
// round brings those lines here.
func readBack(sent, before []string, page notePage) noteRow {
	ours, got := parsePage(sent), parsePage(pageLines(page.content))
	old := parsePage(before)
	for i := range noteTwoWay {
		known := map[string]bool{"": true}
		for _, k := range slices.Concat(lineKeys(ours[i].plain), lineKeys(old[i].plain)) {
			known[k] = true
		}
		if page.truncated || slices.ContainsFunc(lineKeys(got[i].plain), func(k string) bool { return !known[k] }) {
			return noteRow{Page: strings.Join(sent, "\n")}
		}
	}
	return noteRow{Page: page.content, Read: time.Now()}
}

// exchange is one round with Notion.
type exchange struct {
	db      *Store
	ctx     context.Context
	source  string
	skipped []string        // days whose page cannot be written
	offered map[string]bool // projects that the database has as options
}

// offer adds projects to the options of the database, since Notion refuses a page with any other.
// When that cannot be done, the write that follows is refused and goes on without projects.
func (x *exchange) offer(names []string) error {
	fresh := slices.DeleteFunc(slices.Clone(names), func(n string) bool { return x.offered[n] })
	if len(fresh) == 0 {
		return nil
	}
	refused := func(e error) error {
		if no := toolRefused(""); errors.As(e, &no) {
			return nil
		}
		return e
	}
	out, e := x.db.notionCall(x.ctx, "notion-fetch", Obj{"id": x.source})
	if e != nil {
		return refused(e)
	}
	var r struct{ Text string }
	var state struct {
		Schema map[string]struct {
			Type    string
			Options []struct{ Name string }
		}
	}
	_ = json.Unmarshal([]byte(out), &r)
	_, text, _ := strings.Cut(r.Text, "<data-source-state>")
	text, _, _ = strings.Cut(text, "</data-source-state>")
	if json.Unmarshal([]byte(text), &state) != nil || state.Schema["프로젝트"].Type != "multi_select" {
		return nil
	}
	// The statement names every option, because one left out is removed from the pages too.
	// shortcut: an option made in Notion between these two calls is lost, use a statement that only adds once there is one.
	list := []string{}
	for _, o := range state.Schema["프로젝트"].Options {
		list, x.offered[o.Name] = append(list, o.Name), true
	}
	before := len(list)
	for _, n := range fresh {
		if !x.offered[n] {
			list, x.offered[n] = append(list, n), true
		}
	}
	if len(list) == before {
		return nil
	}
	for i, n := range list {
		list[i] = "'" + strings.ReplaceAll(n, "'", "''") + "'"
	}
	_, e = x.db.notionCall(x.ctx, "notion-update-data-source", Obj{"data_source_id": x.source, "statements": `ALTER COLUMN "프로젝트" SET MULTI_SELECT(` + strings.Join(list, ", ") + ")"})
	return refused(e)
}

// state returns the day as it is now, and what is remembered about it.
func (x exchange) state(d string) (v Entry, j State, m noteDay, known bool, e error) {
	x.db.Lock()
	defer x.db.Unlock()
	if !x.db.mirror.On || x.db.mirror.Source != x.source {
		e = errStopped
	}
	m, known = x.db.mirror.Days[d]
	v = x.db.s.Entries[d]
	// Notes on papers and tables of contents stay here. take() merges, so the day keeps them.
	v.Parts = slices.DeleteFunc(slices.Clone(v.Parts), func(p Part) bool { return p.onPaper() || p.outline() })
	return v, x.db.s, m, known, e
}

func (x exchange) remember(d string, m noteDay) error {
	x.db.Lock()
	defer x.db.Unlock()
	if !x.db.mirror.On || x.db.mirror.Source != x.source {
		return errStopped
	}
	if x.db.mirror.Days == nil {
		x.db.mirror.Days = map[string]noteDay{}
	}
	x.db.mirror.Days[d] = m
	return x.db.saveNotionSync()
}

// take puts what came from Notion into the journal. The day may have changed since base was read.
func (x exchange) take(d string, base, got Entry) error {
	x.db.Lock()
	defer x.db.Unlock()
	// A restore or a click on ‘끄기’ may have come in between.
	if !x.db.mirror.On || x.db.mirror.Source != x.source {
		return errStopped
	}
	if sameEntry(base, got) {
		return nil
	}
	now := x.db.s.Entries[d]
	v := x.db.rebase(d, base, got)
	if sameEntry(v, now) {
		return nil
	}
	v.Updated = time.Now().Format(time.RFC3339)
	n := x.db.clone()
	n.put(d, v)
	x.db.noting.own = true
	defer func() { x.db.noting.own = false }()
	return x.db.commit(n)
}

// applyDay returns the day with the merged text and projects. Parts that did not change stay as they are.
func applyDay(j State, v Entry, merged dayText, names []string) Entry {
	old, projects := dayLines(j, v), slices.DeleteFunc(slices.Clone(j.Projects), isGroup)
	out := v
	if !slices.Equal(old[noteWork], merged[noteWork]) {
		out.Work = strings.Join(merged[noteWork], "\n")
	}
	if !slices.Equal(old[noteLearn], merged[noteLearn]) {
		out.Learn = strings.Join(merged[noteLearn], "\n")
	}
	if !slices.Equal(old[noteTasks], merged[noteTasks]) {
		out.Tasks = textTasks(merged[noteTasks])
	}
	if !sameNames(projectNames(v.Projects, projects), slices.DeleteFunc(slices.Clone(names), func(s string) bool {
		return !slices.ContainsFunc(projects, func(p Project) bool { return optionName(p.Name) == s })
	})) {
		out.Projects = []string{}
		for _, p := range projects {
			if slices.Contains(names, optionName(p.Name)) {
				out.Projects = append(out.Projects, p.ID)
			}
		}
	}
	return out
}

func rowProjects(names []string, projects []Project) []Project {
	out := []Project{}
	for _, n := range names {
		p := Project{Name: n}
		if i := slices.IndexFunc(projects, func(p Project) bool { return optionName(p.Name) == n && !isGroup(p) }); i >= 0 {
			p.ID = projects[i].ID
		}
		out = append(out, p)
	}
	return out
}

// extra takes what a further row of a date holds into the day, without ever writing to that row.
func (x *exchange) extra(d string, row remoteRow) error {
	v, j, m, _, e := x.state(d)
	if e != nil {
		return e
	}
	old, seen := m.Extra[row.url]
	if seen && !old.unread(row.edited) {
		return nil
	}
	page, e := x.db.notionRead(x.ctx, pageID(row.url))
	if e != nil {
		return e
	}
	if page.truncated {
		x.skipped = append(x.skipped, d)
		return nil
	}
	was, is := parsePage(pageLines(old.Page)), parsePage(pageLines(page.content))
	mine, projects := dayLines(j, v), j.Projects
	merged := mine
	for i := range noteTwoWay {
		merged[i] = addLines(i, was[i].plain, mine[i], is[i].plain)
	}
	names := projectNames(v.Projects, projects)
	if !seen {
		names = append(names, row.projects...)
	}
	if got := applyDay(j, v, merged, names); !got.blank() {
		if e = x.take(d, v, got); e != nil {
			return e
		}
	}
	if m.Extra = maps.Clone(m.Extra); m.Extra == nil {
		m.Extra = map[string]noteRow{}
	}
	m.Extra[row.url] = noteRow{page.content, row.edited, time.Now()}
	return x.remember(d, m)
}

// day brings one day and its row together.
func (x *exchange) day(d string, row remoteRow) error {
	v, j, m, known, e := x.state(d)
	if e != nil {
		return e
	}
	// Notion writes the address of a page in more than one way.
	known = known && pageID(m.URL) == pageID(row.url)
	blank := v.blank()
	if known {
		changed := m.changedHere(v, j)
		pending := changed && !(blank && m.Emptied) || !blank && m.Emptied || m.Sent != nil
		if !pending && !m.unread(row.edited) {
			return nil
		}
	}
	page, e := x.db.notionRead(x.ctx, pageID(row.url))
	if e != nil {
		return e
	}
	if page.truncated {
		x.skipped = append(x.skipped, d)
		return nil
	}
	raw := pageLines(page.content)
	is, was := parsePage(raw), parsePage(pageLines(m.Page))
	mine, projects := dayLines(j, v), j.Projects
	// A write or a create may have happened although nothing after it did.
	if m.Sent != nil && (m.URL == "" || pageID(m.URL) == pageID(row.url)) && shows(is, m.Text, *m.Sent) {
		m.URL, m.Text, m.Emptied, was, known = row.url, *m.Sent, false, is, true
	}
	// holds is what the page says in Dayfolio's words, merged is what both sides should say.
	var holds, merged dayText
	baseNames, renamed := []string{}, map[string]string{}
	edited := false // in Notion
	for i := range noteTwoWay {
		edited = edited || is[i].head >= 0 && !sameLines(was[i].plain, is[i].plain)
	}
	switch {
	case blank && known:
		if !edited {
			m.Emptied = true
			m.noteRow = noteRow{page.content, row.edited, time.Now()}
			return x.remember(d, m)
		}
		for i := range noteTwoWay {
			holds[i], merged[i] = is[i].plain, is[i].plain
		}
		holds[3], holds[4], holds[noteExtra] = m.Text[3], m.Text[4], m.Text[noteExtra]
		known = false
	case known && !m.Emptied:
		baseNames, renamed = m.known(projects)
		for i := range noteTwoWay {
			holds[i] = m.Text[i]
			// A heading that is gone or renamed changes nothing here.
			if is[i].head >= 0 && !sameLines(was[i].plain, is[i].plain) {
				holds[i] = overlay(was[i].plain, m.Text[i], is[i].plain)
			}
			merged[i] = mergeSection(i, m.Text[i], mine[i], holds[i])
		}
		holds[3], holds[4], holds[noteExtra] = m.Text[3], m.Text[4], m.Text[noteExtra]
	default:
		for i := range noteTwoWay {
			holds[i] = reword(is[i].plain, mine[i])
			if sameLines(holds[i], mine[i]) {
				holds[i] = mine[i]
			}
			merged[i] = joinSection(i, mine[i], holds[i])
		}
		known = false
	}
	merged[3], merged[4], merged[noteExtra] = mine[3], mine[4], mine[noteExtra]

	remote := []string{}
	for _, n := range row.projects {
		if now, ok := renamed[n]; ok {
			n = now
		}
		remote = append(remote, n)
	}
	names := mergeList(baseNames, projectNames(v.Projects, projects), remote, func(s string) string { return s })

	// All text removed in Notion stays removed there only, whatever else the day holds.
	noText := func(t dayText) bool {
		return strings.TrimSpace(strings.Join(slices.Concat(t[noteWork], t[noteLearn], t[noteTasks]), "")) == ""
	}
	if noText(merged) && !noText(mine) {
		merged, holds = mine, mine
	}
	got := applyDay(j, v, merged, names)
	if got.blank() && !blank {
		got, names = v, row.projects
	}
	if e = x.take(d, v, got); e != nil {
		return e
	}
	next := noteDay{URL: row.url, noteRow: noteRow{page.content, row.edited, time.Now()}, Text: holds, Projects: rowProjects(row.projects, projects), Extra: m.Extra}
	now := raw
	for i := range noteHeads {
		s := parsePage(now)[i]
		if i >= noteTwoWay {
			// Only the lines written from here may change.
			before := m.Text[i]
			if !known {
				before = merged[i]
			}
			s = s.only(before)
			if known && slices.Equal(before, merged[i]) {
				continue
			}
		} else if s.plain = reword(s.plain, holds[i]); slices.Equal(merged[i], holds[i]) || slices.Equal(merged[i], s.plain) {
			continue
		}
		now = patchPage(now, i, s, merged[i])
	}
	text, rename := !slices.Equal(now, raw), !sameNames(names, row.projects)
	if rename && m.Refused != nil && sameNames(names, m.Refused) {
		next.Refused, rename = m.Refused, false
	}
	if page.unknown && (text || rename) {
		x.skipped = append(x.skipped, d)
		return x.remember(d, next)
	}
	if text {
		sent := merged
		next.Sent = &sent
	}
	if e = x.remember(d, next); e != nil {
		return e
	}
	if text {
		args := Obj{"page_id": pageID(row.url), "allow_async": false}
		if len(raw) == 0 {
			args["command"], args["new_str"] = "replace_content", strings.Join(now, "\n")
		} else {
			args["command"], args["content_updates"] = "update_content", pageUpdates(raw, now)
		}
		if _, e = x.db.notionCall(x.ctx, "notion-update-page", args); e != nil {
			return e
		}
	}
	if rename {
		if e = x.offer(names); e != nil {
			return e
		}
		if _, e = x.db.notionCall(x.ctx, "notion-update-page", Obj{"page_id": pageID(row.url), "command": "update_properties", "properties": Obj{"프로젝트": names}, "allow_async": false}); e != nil {
			// The text is written already. The projects are tried again when they change.
			if no := toolRefused(""); !errors.As(e, &no) {
				return e
			}
			next.Refused = names
		} else {
			next.Projects = rowProjects(names, projects)
		}
	}
	if text {
		if page, e = x.db.notionRead(x.ctx, pageID(row.url)); e != nil {
			return e
		}
		next.noteRow, next.Sent = readBack(now, raw, page), nil
	}
	next.Text = merged
	return x.remember(d, next)
}

// only keeps the lines of a section that read like one of list.
func (s section) only(list []string) section {
	key := func(l string) string { return strings.NewReplacer("<", "", ">", "").Replace(lineKeys([]string{l})[0]) }
	out := section{head: s.head}
	// A line under one of the day's own headings is ours only if it was written under that one.
	heading, written := "", map[string]bool{}
	for _, l := range list {
		if strings.HasPrefix(l, "### ") {
			heading = key(l)
		}
		written[heading+"\n"+key(l)] = true
	}
	heading = ""
	for i, l := range s.plain {
		if k := key(l); strings.HasPrefix(l, "### ") && written[k+"\n"+k] {
			heading = k
		}
		if written[heading+"\n"+key(l)] {
			out.at, out.plain = append(out.at, s.at[i]), append(out.plain, l)
		}
	}
	return out
}

func dayTitle(d string, v Entry) string {
	text := v.Work + "\n" + v.Learn
	for _, t := range v.Tasks {
		text += "\n" + t.Text
	}
	for _, p := range v.Parts {
		text += "\n" + p.Text
	}
	for _, l := range strings.Split(text, "\n") {
		if l = strings.TrimSpace(strings.TrimLeft(unstyled(l), "#>*-+ \t`")); l != "" {
			r := []rune(l)
			return string(r[:min(len(r), 80)])
		}
	}
	return d
}

// create makes the rows of days that have none. The caller looked them up by date just before.
func (x *exchange) create(dates []string) error {
	for batch := range slices.Chunk(dates, 100) {
		pages, sent, tags := []Obj{}, []noteDay{}, []string{}
		made, bodies := []string{}, [][]string{}
		for _, d := range batch {
			v, j, _, _, e := x.state(d)
			if e != nil {
				return e
			}
			if v.blank() {
				continue
			}
			text, projects := dayLines(j, v), j.Projects
			body := []string{}
			for i, head := range noteHeads {
				if i < noteTwoWay || len(text[i]) > 0 {
					body = append(append(body, "## "+head), encodeSection(i, text[i])...)
				}
			}
			names := projectNames(v.Projects, projects)
			props := Obj{"제목": encodeInline(dayTitle(d, v)), "date:날짜:start": d, "date:날짜:is_datetime": 0}
			if len(names) > 0 {
				props["프로젝트"] = names
				tags = append(tags, names...)
			}
			body = spread(body)
			pages, bodies = append(pages, Obj{"properties": props, "content": strings.Join(body, "\n")}), append(bodies, body)
			// Remembered before it is sent, in case no answer comes back.
			if e = x.remember(d, noteDay{Sent: &text}); e != nil {
				return e
			}
			made, sent = append(made, d), append(sent, noteDay{Text: text, Projects: rowProjects(names, projects)})
		}
		if len(pages) == 0 {
			continue
		}
		if e := x.offer(tags); e != nil {
			return e
		}
		args := Obj{"parent": Obj{"data_source_id": strings.TrimPrefix(x.source, "collection://")}, "pages": pages, "allow_async": false}
		out, e := x.db.notionCall(x.ctx, "notion-create-pages", args)
		tagged := slices.ContainsFunc(sent, func(m noteDay) bool { return len(m.Projects) > 0 })
		if no := toolRefused(""); tagged && errors.As(e, &no) {
			for i, p := range pages {
				delete(p["properties"].(Obj), "프로젝트")
				for _, project := range sent[i].Projects {
					sent[i].Refused = append(sent[i].Refused, project.Name)
				}
				sent[i].Projects = nil
			}
			// Some of the batch may exist by now.
			rows, e2 := x.rows()
			if e2 != nil {
				return e2
			}
			for i := len(made) - 1; i >= 0; i-- {
				if slices.ContainsFunc(rows, func(r remoteRow) bool { return r.date == made[i] }) {
					made, pages, sent, bodies = slices.Delete(made, i, i+1), slices.Delete(pages, i, i+1), slices.Delete(sent, i, i+1), slices.Delete(bodies, i, i+1)
				}
			}
			if len(pages) == 0 {
				continue
			}
			args["pages"] = pages
			out, e = x.db.notionCall(x.ctx, "notion-create-pages", args)
		}
		if e != nil {
			return e
		}
		var r struct{ Pages []struct{ URL string } }
		if json.Unmarshal([]byte(out), &r) != nil || len(r.Pages) != len(pages) {
			// The next round finds by date what did get made.
			return errors.New("Notion 페이지를 만든 결과를 확인할 수 없습니다")
		}
		for i, d := range made {
			// Notion's own words for what was sent are what later changes are measured against.
			page, e := x.db.notionRead(x.ctx, pageID(r.Pages[i].URL))
			if e != nil {
				return e
			}
			m := sent[i]
			m.URL, m.noteRow = r.Pages[i].URL, readBack(bodies[i], nil, page)
			if e = x.remember(d, m); e != nil {
				return e
			}
		}
	}
	return nil
}

func (x *exchange) rows() ([]remoteRow, error) {
	x.db.Lock()
	n := x.db.mirror
	x.db.Unlock()
	return x.db.notionRows(x.ctx, n)
}

func (x *exchange) run() error {
	rows, e := x.rows()
	if e != nil {
		return e
	}
	byDate := map[string][]remoteRow{}
	for _, r := range rows {
		byDate[r.date] = append(byDate[r.date], r)
		for _, p := range r.projects {
			x.offered[p] = true
		}
	}
	x.db.Lock()
	dates := slices.Collect(maps.Keys(x.db.s.Entries))
	x.db.Unlock()
	dates = append(dates, slices.Collect(maps.Keys(byDate))...)
	slices.Sort(dates)
	dates = slices.Compact(dates)
	slices.Reverse(dates) // the latest days first
	missing, failed, first := []string{}, 0, error(nil)
	for _, d := range dates {
		v, j, m, known, e := x.state(d)
		if e != nil {
			return e
		}
		list := byDate[d]
		if len(list) == 0 {
			// A page removed in Notion stays removed until the day is edited here.
			if !v.blank() && (!known || m.URL == "" || m.changedHere(v, j)) {
				missing = append(missing, d)
			}
			continue
		}
		at := max(0, slices.IndexFunc(list, func(r remoteRow) bool { return pageID(r.url) == pageID(m.URL) }))
		for i, r := range list {
			if i != at && e == nil {
				e = x.extra(d, r)
			}
		}
		if e == nil {
			e = x.day(d, list[at])
		}
		if e != nil {
			first = cmp.Or(first, fmt.Errorf("%s · %w", d, e))
			// One bad page must not hold up the others, but a dead connection ends the round.
			if failed++; failed == 3 || errors.Is(e, errStopped) || errors.Is(e, lockMessage) {
				return first
			}
		}
	}
	return cmp.Or(first, x.create(missing))
}

// notionNow exchanges the changes of both sides once.
func (db *Store) notionNow(ctx context.Context) error {
	db.noting.round.Lock()
	defer db.noting.round.Unlock()
	db.Lock()
	if db.noting.timer != nil {
		db.noting.timer.Stop()
		db.noting.timer = nil
	}
	if !db.mirror.On {
		db.Unlock()
		return nil
	}
	db.noting.tried, db.noting.busy = time.Now(), true
	x := &exchange{db: db, ctx: ctx, source: db.mirror.Source, offered: map[string]bool{}}
	db.Unlock()
	db.changed()
	e := x.run()
	db.Lock()
	db.noting.busy = false
	switch {
	case !db.mirror.On: // turned off meanwhile
	case e != nil:
		db.noting.err = e.Error()
	default:
		db.noting.err, db.noting.note, db.noting.last = "", "", time.Now()
		notes, refused := []string{}, 0
		for _, m := range db.mirror.Days {
			if m.Refused != nil {
				refused++
			}
		}
		if refused > 0 {
			notes = append(notes, fmt.Sprintf("Notion이 프로젝트를 받지 않아 %d일은 글만 동기화했습니다. 껐다 켜면 다시 시도합니다.", refused))
		}
		if len(x.skipped) > 0 {
			notes = append(notes, fmt.Sprintf("Notion 페이지가 너무 길거나 읽지 못하는 블록이 있어 %d일은 Notion에 쓰지 않았습니다 · %s", len(x.skipped), strings.Join(x.skipped[:min(len(x.skipped), 3)], ", ")))
		}
		db.noting.note = strings.Join(notes, " ")
	}
	db.Unlock()
	db.changed()
	return e
}
