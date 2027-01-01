package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// JournalSync is this computer's side of a journal that one person's devices share through their
// server, their Google Drive or their iCloud Drive. It is off until the user turns it on. The whole journal stays on
// every device.
type JournalSync struct {
	Where string // "" is the lab server, "google" is Google Drive, "icloud". The rest belongs to that place.
	On    bool
	Key   journalKey
	Chain chain  // this computer's place in Google Drive, or the copy in iCloud Drive
	Vault string // the server's copy that the rest belongs to
	Seq   int64  // its last change that this computer has seen
	Seqs  map[string]int64
	// The journal as this computer and the server last agreed on it.
	Projects []Project
	Sections []Section
	Goals    []Goal
	Entries  map[string]Entry
	Plain    map[string]bool // days, and "" for the lists, whose copy there carries no format
	// Requests without an answer yet. Each may still have changed the server's copy.
	Sent []journalPush
	// iCloud Drive: this computer's name there, and which versions its days include.
	Device string
	Days   map[string]cloudDay
	// The same for another place, for when the user comes back to it. That one holds the next.
	Parked *JournalSync
	V      int // syncFormat of the version that wrote this, none up to 1.8.2
}
type journalPush struct {
	ID    string
	Items []journalItem
}

// journalItem is one day, or the projects, sections and period goals when it has no date.
type journalItem struct {
	Date     string
	Entry    Entry
	Projects []Project
	Sections []Section
	Goals    []Goal
	V        int // itemFormat of the version that wrote it, none up to 1.8.2
}

func (s JournalSync) copy() JournalSync {
	s.Seqs, s.Entries, s.Days = maps.Clone(s.Seqs), maps.Clone(s.Entries), maps.Clone(s.Days)
	if s.Seqs == nil {
		s.Seqs = map[string]int64{}
	}
	if s.Entries == nil {
		s.Entries = map[string]Entry{}
	}
	if s.Days == nil {
		s.Days = map[string]cloudDay{}
	}
	if s.Plain = maps.Clone(s.Plain); s.Plain == nil {
		s.Plain = map[string]bool{}
	}
	return s
}

// format is what an item is sent with. One that 1.8.2 could have written, on top of a copy without
// the format, goes without it too, so that a computer that knows more still completes it.
func format(unmarked bool, v journalItem) int {
	old := len(v.Goals) == 0 && len(v.Entry.Parts) == 0 && len(v.Sections) == 0 && !slices.ContainsFunc(v.Projects, func(p Project) bool { return p.Parent != "" })
	if unmarked && old {
		return 0
	}
	return itemFormat
}

// upgrade makes what an older version remembered be fetched again. That version dropped fields from
// the journal, and only the copies elsewhere can tell that nobody removed them.
func (s *JournalSync) upgrade() {
	for ; s != nil; s = s.Parked {
		if s.V < syncFormat {
			s.V, s.Seq, s.Chain = syncFormat, 0, chain{Root: s.Chain.Root, Born: s.Chain.Born}
		}
	}
}

// fresh keeps only the key and the place. The next exchange then joins both journals and removes nothing.
func (s JournalSync) fresh() JournalSync { return JournalSync{Where: s.Where, Key: s.Key} }

// at returns what is known about a place. The place used until now is parked.
func (s JournalSync) at(where string) JournalSync {
	if s.Where == where {
		return s
	}
	there := JournalSync{Where: where}
	for p := s.Parked; p != nil; p = p.Parked {
		if p.Where == where {
			there = *p
		}
	}
	s.On, s.Parked = false, without(s.Parked, where)
	there.Parked = &s
	return there
}

// without returns the parked places except one.
func without(p *JournalSync, where string) *JournalSync {
	if p == nil || p.Where == where {
		if p != nil {
			return p.Parked
		}
		return nil
	}
	v := *p
	v.Parked = without(p.Parked, where)
	return &v
}

func placeName(where string) string {
	switch where {
	case "google":
		return "Google Drive"
	case "icloud":
		return "iCloud Drive"
	}
	return "서버"
}

// arrived returns the last value of this computer that the server took for an item, although the
// answer got lost. What others wrote after it is then a change of that value. It is known now, so
// it no longer counts as sent without an answer.
func (s *JournalSync) arrived(date string, pushes map[string]string) (last journalItem, ok bool) {
	landed := map[string]bool{}
	for _, id := range pushes {
		landed[id] = true // the others are requests of other devices
	}
	dated := func(v journalItem) bool { return v.Date == date }
	n := -1
	for i, p := range s.Sent {
		if !landed[p.ID] {
			continue
		}
		n = i
		if j := slices.IndexFunc(p.Items, dated); j >= 0 {
			last, ok = p.Items[j], true
		}
	}
	if n < 0 {
		return last, ok
	}
	s.Sent = slices.Clone(s.Sent)
	for i := range n + 1 {
		s.Sent[i].Items = slices.DeleteFunc(slices.Clone(s.Sent[i].Items), dated)
	}
	s.Sent = slices.DeleteFunc(s.Sent, func(p journalPush) bool { return len(p.Items) == 0 })
	return last, ok
}

func (k journalKey) itemName(date string) string {
	if date == "" {
		return k.name("projects")
	}
	return k.name("day " + date)
}
func (k journalKey) fileName(sha string) string { return k.name("file " + sha) }

// syncing is what the running program knows. Everything but the locks is guarded by the journal lock.
type syncing struct {
	text    sync.Mutex // one exchange at a time
	files   sync.Mutex // one round of attachments at a time
	timer   *time.Timer
	due     time.Time
	own     bool // the exchange itself is changing the journal
	tried   time.Time
	last    time.Time
	err     string
	fileErr string
	waiting int              // files that iCloud has not brought here yet
	stored  map[string]int64 // attachments on the server
	missing map[string]bool  // attachments that have not arrived here
	// What was said about papers (papersync.go): the files there, whether this computer has more, what went wrong, and how
	// often an exchange brought something about a paper, which tells the page to read it again.
	talks    map[string]bool
	talksDue bool
	talkErr  string
	talked   map[string]int
}

const syncDelay = 10 * time.Second
const syncRetry = 5 * time.Minute

func (db *Store) saveSync(s JournalSync) error {
	s.V = syncFormat
	if e := saveConfig(db.path("sync.json"), s); e != nil {
		return e
	}
	news := s.On != db.journal.On || (s.Key == nil) != (db.journal.Key == nil)
	db.journal = s
	if news {
		db.changed()
	}
	return nil
}

// A new edit or a foreground check can bring a delayed retry forward.
// The caller holds the journal lock.
func (db *Store) syncSoon(d time.Duration) {
	if !db.journal.On || db.sync.own {
		return
	}
	due := time.Now().Add(d)
	if db.sync.timer == nil {
		db.sync.timer = time.AfterFunc(d, func() { _ = db.syncNow(context.Background()) })
	} else if due.Before(db.sync.due) {
		db.sync.timer.Reset(d)
	} else {
		return
	}
	db.sync.due = due
}

// syncInfo is what the window shows. "key" says that the lab server needs no password. The caller holds the journal lock.
func (db *Store) syncInfo() Obj {
	last, missing := "", []string{}
	if !db.sync.last.IsZero() {
		last = db.sync.last.Format(time.RFC3339)
	}
	for sha := range db.sync.missing {
		missing = append(missing, sha)
	}
	slices.Sort(missing)
	text := db.sync.err
	if text == "" {
		text = cmp.Or(db.sync.fileErr, db.sync.talkErr)
	}
	return Obj{"on": db.journal.On, "key": len(db.journal.at("").Key) > 0, "where": db.journal.Where, "icloud": cloudAvailable(), "waiting": db.sync.waiting, "account": db.account(), "error": text, "last": last, "missing": missing, "limit": shareFileLimit, "talked": maps.Clone(db.sync.talked), "looks": db.looks()}
}

// account names the place, the member and the copy that a dialog shows. Another window may sign in to
// a different account before the user answers. The caller holds the journal lock.
func (db *Store) account() string {
	member, _ := db.member.Load().(string)
	google, _ := db.linked("google")
	return digest(strings.Join([]string{db.journal.Where, member, google.Name, db.journal.Vault}, "\x00"))[:16]
}

// signInNote stays beside Google Drive until syncing works.
func (db *Store) signInNote(text string) {
	db.linkMu.Lock()
	db.failed["google"] = text
	db.linkMu.Unlock()
	db.changed()
}

func (db *Store) syncAPI(ctx context.Context, v Request) (Obj, error) {
	var e error
	if v.Account != "" && (v.Op == "on" || v.Op == "off" || v.Op == "clear") {
		db.Lock()
		now := db.account()
		db.Unlock()
		if v.Account != now {
			return nil, errors.New("동기화하는 계정이나 사본이 바뀌었습니다. 내용을 다시 확인한 뒤 시도하세요")
		}
	}
	switch v.Op {
	case "on":
		if e = db.startSync(ctx, v.Where, v.Password); e != nil && v.Where == "google" {
			// Stays on the page, which then offers to sign in again.
			db.signInNote(e.Error())
		}
	case "off":
		// A sign-in that is still open would turn it on again.
		open := db.linkInfo()["google"].(Obj)["pending"] == true
		db.stopSignIn("google")
		if e = db.pauseSync(); open {
			db.signInNote("동기화를 꺼서 로그인을 취소했습니다")
		}
	case "now":
		e = db.syncNow(ctx)
	case "look":
		// The window came to the front. The user may have written on another device.
		db.Lock()
		if wait := 30*time.Second - time.Since(db.sync.tried); wait > 0 {
			db.syncSoon(wait)
		} else if db.journal.On {
			go db.syncNow(context.Background())
		}
		db.Unlock()
	case "clear":
		e = db.clearVault(ctx, v.Where)
	default:
		e = errors.New("잘못된 요청입니다")
	}
	if e != nil {
		return nil, e
	}
	db.Lock()
	defer db.Unlock()
	out := Obj{"sync": db.syncInfo()}
	if v.Op == "on" {
		out["state"] = db.s
	}
	return out, nil
}

func (db *Store) hub() Endpoint {
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	return db.sharing.Client
}

// journalPage is the server's answer to "journal".
type journalPage struct {
	ID    string
	Seq   int64
	More  bool
	Items map[string]VaultItem
	Files map[string]int64
	Talks []string // files about papers; none from a server up to 1.24
	Key   WrappedKey
	Chain chain `json:"-"` // where Google Drive goes on
}

// journalPlace is where one person's devices keep their journal: the lab server, Google Drive or iCloud Drive.
type journalPlace interface {
	putFile(ctx context.Context, vault, name string, size int64, src io.Reader) error
	getFile(ctx context.Context, vault, name string) (io.ReadCloser, error)
	drop(ctx context.Context, s JournalSync, unused []VaultRef) error
	// dropTalks deletes files about papers. putFile and getFile take their names, too.
	dropTalks(ctx context.Context, s JournalSync, names []string) error
	// clear deletes the copy that s belongs to.
	clear(ctx context.Context, s JournalSync) error
}

// journalChain is a place that takes one change after another. iCloud Drive cannot do that.
type journalChain interface {
	journalPlace
	// pull returns what changed after s.Seq.
	pull(ctx context.Context, s JournalSync) (journalPage, error)
	// push offers changes. A change that another device made first makes the offer late.
	push(ctx context.Context, s JournalSync, id string, items []VaultRef, body []byte) (pushed, error)
}

// pushed is what became of an offer. Seq and Chain are what this computer has seen now.
type pushed struct {
	Seq   int64
	Saved map[string]int64
	Late  int
	Chain chain
}

func (db *Store) remoteFor(s JournalSync) journalPlace {
	switch s.Where {
	case "google":
		return drive{db}
	case "icloud":
		return cloud{s.Chain.Root}
	}
	return labServer{db.hub()}
}

type labServer struct{ ep Endpoint }

func (l labServer) pull(ctx context.Context, s JournalSync) (page journalPage, e error) {
	_, e = l.ep.ask(ctx, HubRequest{Op: "journal", Since: s.Seq}, nil, 0, &page)
	return page, e
}
func (l labServer) push(ctx context.Context, s JournalSync, id string, items []VaultRef, body []byte) (pushed, error) {
	var out pushed
	q := HubRequest{Op: "journal-put", Vault: s.Vault, Push: id, Items: items}
	if _, e := l.ep.ask(ctx, q, bytes.NewReader(body), int64(len(body)), &out); e != nil {
		return out, e
	}
	// Only when nobody else wrote in between is there nothing to ask for again.
	if out.Seq != s.Seq+int64(len(out.Saved)) {
		out.Seq = s.Seq
	}
	return out, nil
}
func (l labServer) putFile(ctx context.Context, vault, name string, size int64, src io.Reader) error {
	_, _, e := l.ep.remote(ctx, HubRequest{Op: "journal-file-put", Vault: vault, Items: []VaultRef{{Name: name, Size: size}}}, src, size)
	return e
}
func (l labServer) getFile(ctx context.Context, vault, name string) (io.ReadCloser, error) {
	return l.ep.ask(ctx, HubRequest{Op: "journal-file", Vault: vault, Items: []VaultRef{{Name: name}}}, nil, 0, nil)
}
func (l labServer) drop(ctx context.Context, s JournalSync, unused []VaultRef) error {
	_, _, e := l.ep.remote(ctx, HubRequest{Op: "journal-drop", Vault: s.Vault, Since: s.Seq, Items: unused}, nil, 0)
	return e
}
func (l labServer) dropTalks(ctx context.Context, s JournalSync, names []string) error {
	refs := []VaultRef{}
	for _, name := range names {
		refs = append(refs, VaultRef{Name: name})
	}
	return l.drop(ctx, s, refs)
}
func (l labServer) clear(ctx context.Context, s JournalSync) error {
	var page journalPage
	if _, e := l.ep.ask(ctx, HubRequest{Op: "journal", Since: 1 << 62}, nil, 0, &page); e != nil {
		return e
	}
	if s.Vault != "" && s.Vault != page.ID {
		return errors.New("서버에 있는 사본이 다른 기기에서 새로 만들어졌습니다. ‘지금 동기화’를 누른 뒤 다시 확인하세요")
	}
	_, _, e := l.ep.remote(ctx, HubRequest{Op: "journal-clear", Vault: page.ID}, nil, 0)
	return e
}

var errNoKey = errors.New("이 기기에서 일지를 열려면 비밀번호가 필요합니다")

// serverKey returns the key of the journal on the lab server, from this computer or with the password.
func (db *Store) serverKey(ctx context.Context, password string) (journalKey, error) {
	ep := db.hub()
	if ep.Token == "" {
		return nil, errors.New("먼저 로그인하세요")
	}
	db.Lock()
	key := db.journal.at("").Key
	db.Unlock()
	if key != nil {
		return key, nil
	}
	var page journalPage
	if _, e := ep.ask(ctx, HubRequest{Op: "journal", Since: 1 << 62}, nil, 0, &page); e != nil {
		return nil, e
	}
	if page.Key.ID == "" {
		return nil, errors.New("이 계정에는 아직 비밀번호가 없습니다. 공동 공간의 서버 연결에서 먼저 정하세요")
	}
	if password == "" {
		return nil, errNoKey
	}
	return page.Key.unwrap(password)
}

func (db *Store) startSync(ctx context.Context, where, password string) error {
	var key journalKey
	var at chain
	var e error
	switch where {
	case "":
		key, e = db.serverKey(ctx, password)
	case "google":
		db.Lock()
		s := db.journal.at(where)
		db.Unlock()
		key, at, e = drive{db}.join(ctx, s)
	case "icloud":
		db.Lock()
		s := db.journal.at(where)
		db.Unlock()
		key, at, e = joinCloud(s)
	default:
		e = errors.New("잘못된 요청입니다")
	}
	if e != nil {
		return e
	}
	db.Lock()
	// The journal as it was before anything from elsewhere came in.
	before, _ := json.Marshal(db.s)
	e = atom(db.path("history", "before-sync-"+time.Now().Format("20060102-150405")+".json"), before)
	if e == nil {
		e = ctx.Err() // turned off meanwhile
	}
	if e == nil {
		s := db.journal.at(where)
		// What this computer knows about one place or copy says nothing about another.
		if s.Chain.Root != at.Root {
			s = JournalSync{Where: where, Chain: at, Parked: s.Parked}
		}
		if db.journal.Where != where || db.journal.Chain.Root != at.Root {
			db.sync.stored, db.sync.missing, db.sync.last, db.sync.waiting = map[string]int64{}, nil, time.Time{}, 0
			db.sync.talks, db.sync.talkErr = nil, ""
		}
		s.On, s.Key = true, key
		e = db.saveSync(s)
	}
	db.Unlock()
	if e != nil {
		return e
	}
	if e = db.syncNow(ctx); e != nil {
		return errors.Join(e, db.pauseSync())
	}
	// What an earlier sign-in could not finish is done now.
	db.linkMu.Lock()
	delete(db.failed, where)
	db.linkMu.Unlock()
	return nil
}

// pauseSync turns syncing off on this computer. Turning it on again continues where it stopped.
func (db *Store) pauseSync() error {
	db.Lock()
	defer db.Unlock()
	s := db.journal
	s.On = false
	db.sync.err, db.sync.fileErr, db.sync.talkErr = "", "", ""
	return db.saveSync(s)
}

// clearVault deletes the copy at a place, which may be the one that is not in use.
func (db *Store) clearVault(ctx context.Context, where string) error {
	db.Lock()
	s := db.journal.at(where)
	db.Unlock()
	reason, e := "", db.remoteFor(s).clear(ctx, s)
	if errors.Is(e, errDriveGone) || errors.Is(e, errCloudGone) {
		reason = e.Error()
	} else if e != nil {
		return e
	}
	db.Lock()
	if now := db.journal; now.Where != where {
		defer db.Unlock()
		cleared := s.fresh()
		cleared.Parked = without(now.Parked, where)
		now.Parked = &cleared
		return errors.Join(e, db.saveSync(now))
	}
	db.Unlock()
	return errors.Join(e, db.stopSync(nil, reason, false))
}

// stopSync turns syncing off and forgets the copy elsewhere. The journal itself is not touched. An
// exchange passes its key: when the user has turned to another copy meanwhile, that one goes on.
func (db *Store) stopSync(from journalKey, reason string, forgetKey bool) error {
	db.Lock()
	defer db.Unlock()
	if from != nil && !db.still(from) {
		return errStopped
	}
	s := db.journal.fresh()
	s.Parked = db.journal.Parked
	if forgetKey {
		s.Key = nil
	}
	db.sync.err, db.sync.fileErr, db.sync.talkErr, db.sync.missing, db.sync.talks = reason, "", "", nil, nil
	return db.saveSync(s)
}

// elsewhere reports that this journal belongs to Google Drive or iCloud Drive, which signing in or out
// of the lab server must not touch. The caller holds the journal lock.
func (db *Store) elsewhere() bool {
	_, linked := db.linked("google")
	return db.journal.Where == "google" && linked || db.journal.Where == "icloud"
}

// hubAccount starts over for another account on the lab server.
func (db *Store) hubAccount(key journalKey) error {
	db.Lock()
	defer db.Unlock()
	return db.setHubKey(key)
}

// setHubKey forgets the lab server's copy and keeps the key. The caller holds the journal lock.
func (db *Store) setHubKey(key journalKey) error {
	if db.elsewhere() {
		s := db.journal
		s.Parked = &JournalSync{Key: key, Parked: without(s.Parked, "")}
		return db.saveSync(s)
	}
	db.sync.err, db.sync.fileErr, db.sync.talkErr, db.sync.missing, db.sync.talks = "", "", "", nil, nil
	return db.saveSync(JournalSync{Key: key, Parked: db.journal.at("").Parked})
}

// Exchange paper history with the journal before reporting success. Large attachments can follow.
func (db *Store) syncNow(ctx context.Context) error {
	db.sync.text.Lock()
	defer db.sync.text.Unlock()
	db.Lock()
	if db.sync.timer != nil {
		db.sync.timer.Stop()
		db.sync.timer = nil
	}
	if !db.journal.On {
		db.Unlock()
		return nil
	}
	db.sync.tried = time.Now()
	db.Unlock()
	e := db.exchange(ctx)
	if e == nil {
		db.syncTalks(ctx)
	}
	db.Lock()
	old := db.sync.err
	switch {
	case !db.journal.On: // stopped meanwhile, and the reason is already set
	case e == nil:
		db.sync.err, db.sync.last = "", time.Now()
	default:
		db.sync.err = e.Error()
		if db.journal.Where == "google" || db.sync.talksDue || len(db.unsent()) > 0 {
			db.syncSoon(syncRetry)
		}
	}
	news := old != db.sync.err
	db.Unlock()
	if news {
		db.changed()
	}
	if e == nil {
		go db.syncFiles()
	}
	return e
}

func (db *Store) exchange(ctx context.Context) error {
	db.Lock()
	now := db.journal
	db.Unlock()
	if now.Where == "icloud" {
		return db.cloudExchange(ctx)
	}
	at := db.remoteFor(now).(journalChain) // not under the journal lock, which signing out takes last
	for range 5 {
		if e := db.pull(ctx, at); e == errMoved {
			continue
		} else if e != nil {
			return e
		}
		for {
			sent, late, e := db.push(ctx, at)
			if e != nil {
				return e
			}
			if late {
				break // another device was faster
			}
			if !sent {
				return db.compact(ctx)
			}
		}
	}
	return errors.New("다른 기기가 동시에 저장하고 있습니다. 잠시 뒤에 다시 동기화합니다")
}

var errStopped = errors.New("동기화를 멈췄습니다")

// still reports whether the exchange that started with this key may go on. The caller holds the lock.
func (db *Store) still(key journalKey) bool {
	return db.journal.On && bytes.Equal(db.journal.Key, key)
}

// pull brings in what other devices changed. All pages are read before anything is applied, because
// a day can name a project from a later page.
func (db *Store) pull(ctx context.Context, at journalChain) error {
	db.Lock()
	from := db.journal
	db.Unlock()
	key, vault, seq := from.Key, from.Vault, from.Seq
	items, page := map[string]VaultItem{}, journalPage{More: true}
	for page.More {
		next := from
		next.Seq = seq
		var e error
		page, e = at.pull(ctx, next)
		var moved movedDrive
		switch {
		case errors.As(e, &moved):
			return db.moveTo(key, moved)
		case errors.Is(e, errDriveGone):
			return errors.Join(e, db.stopSync(key, e.Error(), false))
		case e != nil:
			return e
		}
		// A server that went back to 1.5 has dropped it. The key here still opens the journal.
		if page.Key.ID == "" {
			return errors.New("서버에서 비밀번호 정보가 사라졌습니다. 공동 공간의 서버 연결에서 비밀번호를 다시 정하세요")
		}
		if page.Key.ID != key.id() {
			e := errors.New("다른 기기에서 비밀번호를 새로 정했습니다. 동기화를 다시 켜고 새 비밀번호를 입력하세요")
			return errors.Join(e, db.stopSync(key, e.Error(), true))
		}
		if vault == "" {
			vault = page.ID
		}
		if page.ID != vault || page.Seq < seq {
			e := errors.New("서버에 있던 일지 사본이 지워졌습니다. 동기화를 다시 켜면 이 기기의 일지를 올립니다")
			return errors.Join(e, db.stopSync(key, e.Error(), false))
		}
		maps.Copy(items, page.Items)
		seq = page.Seq
	}
	type change struct {
		journalItem
		pushes map[string]string
	}
	got := []change{}
	for name, it := range items {
		b, e := key.open(name, it.Data)
		if e != nil {
			return e
		}
		var v journalItem
		if json.Unmarshal(b, &v) != nil {
			return errSealed
		}
		got = append(got, change{v, it.Pushes})
	}
	db.Lock()
	defer db.Unlock()
	if !db.still(key) {
		return errStopped
	}
	db.sync.stored = page.Files
	db.sync.talks = talksListed(page.Talks)
	if page.Talks == nil {
		db.sync.talkErr = "서버 프로그램이 오래되어 논문의 대화와 번역은 옮기지 못합니다. 서버 관리자에게 업데이트를 요청하세요"
	}
	s, n := db.journal.copy(), db.clone()
	for _, v := range got {
		mine, arrived := s.arrived(v.Date, v.pushes)
		// What an old version dropped comes back from here. The server's copy still lacks it, so it is
		// remembered as it is there and goes up again.
		full := restore(v.journalItem, journalItem{Projects: n.Projects, Sections: n.Sections, Goals: n.Goals, Entry: n.Entries[v.Date]})
		s.Plain[v.Date] = v.V < itemFormat
		if v.Date == "" {
			base, sections, goals := s.Projects, s.Sections, s.Goals
			if arrived {
				base, sections, goals = mine.Projects, mine.Sections, mine.Goals
			} else if s.Vault == "" {
				base = joinBase(db.untouchedProjects(), n.Projects, full.Projects)
			}
			n.Projects = mergeProjects(base, n.Projects, full.Projects)
			n.Sections = mergeSections(sections, n.Sections, full.Sections)
			n.Goals = mergeGoals(goals, n.Goals, full.Goals)
			s.Projects, s.Sections, s.Goals = v.Projects, v.Sections, v.Goals
			continue
		}
		base := s.Entries[v.Date]
		if arrived {
			base = mine.Entry
		}
		if v.V < 2 {
			// The old version never had the parts, so their absence is no removal.
			base.Parts = full.Entry.Parts
		}
		n.put(v.Date, mergeEntry(base, n.Entries[v.Date], full.Entry))
		s.Entries[v.Date] = v.Entry
	}
	n.dropUnknownProjects()
	for name, it := range items {
		s.Seqs[name] = it.Seq
	}
	s.Vault, s.Seq, s.Chain = vault, seq, page.Chain
	if !sameState(n, db.s) {
		db.sync.own = true
		e := db.commit(n)
		db.sync.own = false
		if e != nil {
			return e
		}
	}
	return db.saveSync(s)
}

// untouchedProjects are those that every new journal starts with and no day here uses. A device
// that joins must not bring them back after they were deleted.
func (db *Store) untouchedProjects() []Project {
	return slices.DeleteFunc(slices.Clone(firstProjects), func(p Project) bool {
		for _, v := range db.s.Entries {
			if slices.Contains(v.Projects, p.ID) {
				return true
			}
		}
		return false
	})
}
func sameState(a, b State) bool {
	return slices.Equal(a.Goals, b.Goals) && slices.Equal(a.Projects, b.Projects) && slices.Equal(a.Sections, b.Sections) && maps.EqualFunc(a.Entries, b.Entries, sameEntry)
}

// unsent lists what the server does not have yet. Projects go alone and first, so that no other
// device meets a day with a project it does not know. The caller holds the journal lock.
func (db *Store) unsent() []journalItem {
	if !slices.Equal(db.s.Goals, db.journal.Goals) || !slices.Equal(db.s.Projects, db.journal.Projects) || !slices.Equal(db.s.Sections, db.journal.Sections) {
		return []journalItem{{Projects: db.s.Projects, Sections: db.s.Sections, Goals: db.s.Goals}}
	}
	out := []journalItem{}
	for d, v := range db.s.Entries {
		if !sameEntry(v, db.journal.Entries[d]) {
			out = append(out, journalItem{Date: d, Entry: v})
		}
	}
	for d, v := range db.journal.Entries {
		if _, here := db.s.Entries[d]; !here && !v.empty() {
			out = append(out, journalItem{Date: d})
		}
	}
	slices.SortFunc(out, func(a, b journalItem) int { return strings.Compare(b.Date, a.Date) })
	return out
}

// push offers a batch of changes. Those that another device changed since are refused.
func (db *Store) push(ctx context.Context, at journalChain) (sent, late bool, e error) {
	db.Lock()
	s, key := db.journal.copy(), db.journal.Key
	list := db.unsent()
	push, refs, body := id(), []VaultRef{}, []byte{}
	for i, v := range list {
		v.V = format(s.Plain[v.Date], v)
		list[i].V = v.V
		b, _ := json.Marshal(v)
		name := key.itemName(v.Date)
		b = key.seal(name, b)
		if i == 500 || i > 0 && len(body)+len(b) > vaultPage {
			list = list[:i]
			break
		}
		refs = append(refs, VaultRef{Name: name, Seq: s.Seqs[name], Size: int64(len(b))})
		body = append(body, b...)
	}
	if len(list) > 0 {
		s.Sent = append(slices.Clone(s.Sent), journalPush{push, list})
		e = db.saveSync(s)
	}
	db.Unlock()
	if len(list) == 0 || e != nil {
		return false, false, e
	}
	out, e := at.push(ctx, s, push, refs, body)
	db.Lock()
	defer db.Unlock()
	if !db.still(key) {
		return false, false, errStopped
	}
	s = db.journal.copy()
	if no := refusal(""); errors.As(e, &no) {
		s.Sent = slices.DeleteFunc(slices.Clone(s.Sent), func(p journalPush) bool { return p.ID == push })
		return false, false, errors.Join(e, db.saveSync(s))
	} else if e != nil {
		return false, false, e
	}
	for _, v := range list {
		name := key.itemName(v.Date)
		n, ok := out.Saved[name]
		if !ok {
			continue
		}
		s.Seqs[name], s.Plain[v.Date] = n, v.V < itemFormat
		if v.Date == "" {
			s.Projects, s.Sections, s.Goals = v.Projects, v.Sections, v.Goals
		} else {
			s.Entries[v.Date] = v.Entry
		}
	}
	s.Seq, s.Chain = out.Seq, out.Chain
	// A request that is still on its way can no longer change anything that this one changed.
	if out.Late == 0 {
		s.Sent = nil
	}
	return true, out.Late > 0, db.saveSync(s)
}

// syncFiles moves attachments after the text, one at a time. Only what a day refers to is kept.
func (db *Store) syncFiles() {
	if !db.sync.files.TryLock() {
		return // the round in progress looks again before it ends
	}
	defer db.sync.files.Unlock()
	tried := map[string]bool{}
	var trouble error
	for {
		db.Lock()
		now := db.journal
		on, key, vault := now.On, now.Key, now.Vault
		used, missing, todo := map[string]bool{}, map[string]bool{}, []File{}
		if on {
			for _, v := range db.s.Entries {
				for _, f := range v.Files {
					name := key.fileName(f.SHA)
					if used[name] {
						continue
					}
					used[name] = true
					_, there := db.sync.stored[name]
					_, e := os.Stat(db.file("", f))
					if e != nil {
						missing[f.SHA] = true
					}
					if there == (e != nil) && !tried[f.SHA] && f.Size <= shareFileLimit {
						todo = append(todo, f)
					}
				}
			}
		}
		unused := []VaultRef{}
		for name := range db.sync.stored {
			if !used[name] {
				unused = append(unused, VaultRef{Name: name})
			}
		}
		news := !maps.Equal(missing, db.sync.missing)
		db.sync.missing = missing
		settled := len(db.unsent()) == 0
		if len(todo) == 0 {
			text := ""
			if trouble != nil {
				text = trouble.Error()
			}
			news = news || text != db.sync.fileErr
			db.sync.fileErr = text
		}
		db.Unlock()
		if news {
			db.changed()
		}
		if !on {
			return
		}
		at := db.remoteFor(now)
		if len(todo) == 0 {
			if settled && len(unused) > 0 {
				ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
				defer cancel()
				_ = at.drop(ctx, now, unused[:min(len(unused), 1000)])
			}
			return
		}
		for _, f := range todo {
			db.Lock()
			on = db.still(key)
			db.Unlock()
			if !on {
				break
			}
			tried[f.SHA] = true
			move := db.sendFile
			if missing[f.SHA] {
				move = db.fetchFile
			}
			if e := move(at, key, vault, f); e != nil {
				trouble = e
				if e.Error() == errVault.Error() {
					return
				}
			}
		}
	}
}

func (db *Store) sendFile(at journalPlace, key journalKey, vault string, f File) error {
	path := db.file("", f)
	if e := verifyObject(path, f); e != nil {
		return e
	}
	src, e := os.Open(path)
	if e != nil {
		return e
	}
	defer src.Close()
	ref := VaultRef{Name: key.fileName(f.SHA), Size: sealedSize(f.Size)}
	if e = at.putFile(context.Background(), vault, ref.Name, ref.Size, key.sealFile(f.SHA, src)); e != nil {
		return e
	}
	db.Lock()
	defer db.Unlock()
	db.sync.stored[ref.Name] = ref.Size
	return nil
}

func (db *Store) fetchFile(at journalPlace, key journalKey, vault string, f File) error {
	ctx, cancel := context.WithTimeout(context.Background(), transferTime(f.Size))
	defer cancel()
	r, e := at.getFile(ctx, vault, key.fileName(f.SHA))
	if e != nil {
		return e
	}
	defer r.Close()
	temp := db.path(".receiving")
	os.Remove(temp) // from a program that ended in the middle
	defer os.Remove(temp)
	n, sha, e := writeBlob(temp, key.openFile(f.SHA, r), f.Size)
	if e != nil || n != f.Size || sha != f.SHA {
		return errors.New("첨부 파일을 끝까지 받지 못했습니다. " + f.Name)
	}
	db.Lock()
	defer db.Unlock()
	// The day may have changed while the file was on its way.
	for _, v := range db.s.Entries {
		if slices.ContainsFunc(v.Files, func(x File) bool { return x.SHA == f.SHA }) {
			_, e = db.place(temp, f)
			break
		}
	}
	return e
}

// finishSync sends the last changes and attachments before the program ends, unless the server takes too long.
func (db *Store) finishSync(limit time.Duration) {
	db.Lock()
	on, text := db.journal.On, len(db.unsent()) > 0 || db.sync.talksDue
	online := db.sync.err == "" && !db.sync.last.IsZero()
	db.Unlock()
	if !on || !text && !online {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		if text {
			if db.syncNow(ctx) != nil {
				return
			}
		} else {
			// An exchange already underway may still be sending paper history.
			db.sync.text.Lock()
			db.sync.text.Unlock()
		}
		db.syncFiles()
		db.sync.files.Lock() // a round that was already running
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
