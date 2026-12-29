package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// Text that Notion's Markdown could read as something else.
var awkward = []string{"a_b_c", "2*3*4", "**굵게**", "`x_*<y>`", "<tag>", "a < b > c", "$5 and $10", "# 제목 아님", "## 다음 할 일",
	"### 소제목", "#태그", "3. 세 번째", "10) 열", "1.5 mg", "- 항목", "* 별", "+ 더하기", "- [ ] 상자", "> 인용", "---", "___", "===",
	`\`, `a\*b`, "```", "``", "`", "~~취소~~", "~", "[링크](https://example.test/a_b)", "[1] 문헌", "{값}", "a|b", "x^2", "<p />",
	"<empty-block/>", `<span color="red">빨강</span>`, "$$", "![그림](x)", "<page url=x>", "끝\\", " 가운데 ", "한글"}

func randomLine(r *rand.Rand) string {
	if r.IntN(8) == 0 {
		return ""
	}
	line := []string{"", "", "  ", "\t", "    "}[r.IntN(5)]
	for range 1 + r.IntN(3) {
		line += awkward[r.IntN(len(awkward))] + []string{"", " "}[r.IntN(2)]
	}
	return line
}

// normalized rewrites Markdown the way Notion may: it drops empty lines, spacing at the ends and
// indentation outside lists, renames empty blocks and drops escapes that are not needed.
func normalized(content string) string {
	in := strings.Split(content, "\n")
	code, out := fenced(in), []string{}
	drop := strings.NewReplacer(`\\`, `\\`, `\_`, "_", `\(`, "(", `\)`, ")")
	for i, l := range in {
		if !code[i] {
			l = strings.TrimRight(l, " \t")
			if t := strings.TrimLeft(l, " "); !strings.HasPrefix(t, "- ") {
				l = t
			}
			if l == "" {
				continue
			}
			if l == "<p />" {
				l = "<empty-block/>"
			}
			if !strings.Contains(l, "`") {
				l = drop.Replace(l)
			}
		}
		out = append(out, l)
	}
	return strings.Join(out, "\n")
}

func TestNotionMarkdownRoundTrip(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	for n := range 20000 {
		text := []string{}
		for range r.IntN(8) {
			text = append(text, randomLine(r))
		}
		code := fenced(text)
		want := slices.Clone(text)
		for i := range want {
			if !code[i] && strings.TrimSpace(want[i]) == "" {
				want[i] = "" // indentation alone is not kept
			}
		}
		page := append([]string{"## " + noteHeads[0]}, encodeLines(text)...)
		page = append(page, "## "+noteHeads[1], "뒤")
		got := parsePage(page)
		if !slices.Equal(got[0].plain, want) && !(len(got[0].plain)+len(want) == 0) {
			t.Fatalf("%d: %q\nsent %q\ngot %q", n, text, page, got[0].plain)
		}
		back := parsePage(strings.Split(normalized(strings.Join(page, "\n")), "\n"))
		if !sameLines(back[0].plain, want) || !slices.Equal(back[1].plain, []string{"뒤"}) {
			t.Fatalf("%d after Notion: %q\ngot %q", n, text, back[0].plain)
		}
		task := Task{strings.TrimSpace(randomLine(r)) + " 일", r.IntN(2) == 0}
		lines := parsePage(append([]string{"## " + noteHeads[2]}, encodeSection(noteTasks, []string{taskText(task)})...))[noteTasks].plain
		if back := textTasks(lines); len(back) != 1 || back[0] != task && !strings.Contains(task.Text, "<br>") {
			t.Fatalf("%d task %q %+v", n, task.Text, back)
		}
	}
}

func TestPageUpdatesAreExact(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	some := func() []string {
		out := []string{}
		for range r.IntN(9) {
			out = append(out, []string{"a", "a", "b", "ab", "c", ""}[r.IntN(6)])
		}
		return out
	}
	for n := range 20000 {
		old, now := some(), some()
		content := strings.Join(old, "\n")
		if content == "" {
			continue
		}
		for _, u := range pageUpdates(old, now) {
			from := u["old_str"].(string)
			if from == "" || strings.Index(content, from) != strings.LastIndex(content, from) || !strings.Contains(content, from) {
				t.Fatalf("%d: %q in %q (%q to %q)", n, from, content, old, now)
			}
			content = strings.Replace(content, from, u["new_str"].(string), 1)
		}
		if !sameLines(strings.Split(content, "\n"), now) {
			t.Fatalf("%d: %q to %q gave %q", n, old, now, content)
		}
	}
}

type fakePage struct {
	content, date      string
	projects           []string
	edited             int
	truncated, unknown bool
}

// fakeNotion stores one page with at most one database in it.
type fakeNotion struct {
	f                  *fakeService
	parent             string
	rows               map[string]*fakePage
	databases, clock   int
	writes             []string
	loseCreate, noRead bool
}

var fakeParent = strings.Repeat("a", 32)

const fakeSource = "collection://1111-22"

var fakeDB = strings.Repeat("d", 32)

func (n *fakeNotion) touch(p *fakePage) {
	n.clock++
	p.edited = n.clock
}

func (n *fakeNotion) add(date, content string, projects ...string) string {
	id := fmt.Sprintf("%032x", len(n.rows)+1)
	for n.rows[id] != nil {
		id = fmt.Sprintf("%032x", n.clock+1000)
	}
	p := &fakePage{content: content, date: date, projects: projects}
	n.touch(p)
	n.rows[id] = p
	return id
}

func (n *fakeNotion) call(name string, args Obj) (string, error) {
	answer := func(v any) (string, error) {
		b, _ := json.Marshal(v)
		return string(b), nil
	}
	page := func(content string, p *fakePage) (string, error) {
		v := Obj{"url": "x", "text": "<page url=\"x\">\n<properties>{}</properties>\n<content>\n" + content + "\n</content>\n</page>"}
		if p != nil && p.truncated {
			v["truncated"] = true
		}
		if p != nil && p.unknown {
			v["unknown_block_count"] = 1
		}
		return answer(v)
	}
	text := func(k string) string { s, _ := args[k].(string); return s }
	switch name {
	case "notion-fetch":
		switch id := text("id"); {
		case id == fakeParent:
			return page(n.parent, nil)
		case id == fakeDB || strings.HasSuffix(id, fakeDB):
			return answer(Obj{"text": "<database><data-sources><data-source url=\"" + fakeSource + "\"></data-source></data-sources></database>"})
		case n.noRead:
			return "", errors.New("rate limited")
		case n.rows[id] != nil:
			return page(n.rows[id].content, n.rows[id])
		}
	case "notion-create-database":
		n.databases++
		n.writes = append(n.writes, "database")
		n.parent += "\n<database url=\"https://www.notion.so/" + fakeDB + "\" inline=\"false\">" + notionDB + "</database>"
		return "Created database <database url=\"https://www.notion.so/" + fakeDB + "\">\n<data-source url=\"" + fakeSource + "\">", nil
	case "notion-create-pages":
		out := []Obj{}
		for _, x := range args["pages"].([]any) {
			v := x.(map[string]any)
			props := v["properties"].(map[string]any)
			names := []string{}
			for _, s := range props["프로젝트"].([]any) {
				names = append(names, s.(string))
			}
			n.writes = append(n.writes, "create "+props["date:날짜:start"].(string))
			id := n.add(props["date:날짜:start"].(string), normalized(v["content"].(string)), names...)
			out = append(out, Obj{"url": "https://www.notion.so/" + id})
		}
		if n.loseCreate {
			return "", errors.New("connection lost")
		}
		return answer(Obj{"pages": out})
	case "notion-query-data-sources":
		data := args["data"].(map[string]any)
		if data["data_source_url"] != fakeSource || n.databases == 0 {
			return "", errors.New("no such data source")
		}
		ids := slices.Sorted(maps.Keys(n.rows))
		from := 0
		if c, ok := data["start_cursor"].(string); ok {
			from = slices.Index(ids, c)
		}
		rows := []Obj{}
		for _, id := range ids[from:min(len(ids), from+3)] {
			p := n.rows[id]
			names, _ := json.Marshal(p.projects)
			rows = append(rows, Obj{"url": "https://www.notion.so/" + id, "date:날짜:start": p.date, "프로젝트": string(names),
				"수정 시각": time.Date(2026, 1, 1, 0, p.edited, 0, 0, time.UTC).Format(time.RFC3339)})
		}
		v := Obj{"results": rows, "has_more": from+3 < len(ids)}
		if from+3 < len(ids) {
			v["next_cursor"] = ids[from+3]
		}
		return answer(v)
	case "notion-update-page":
		p := n.rows[text("page_id")]
		if p == nil || args["allow_deleting_content"] != nil {
			return "", errors.New("no such page")
		}
		n.writes = append(n.writes, text("command")+" "+p.date)
		switch text("command") {
		case "replace_content":
			p.content = text("new_str")
		case "update_properties":
			p.projects = nil
			for _, s := range args["properties"].(map[string]any)["프로젝트"].([]any) {
				p.projects = append(p.projects, s.(string))
			}
		case "update_content":
			for _, x := range args["content_updates"].([]any) {
				u := x.(map[string]any)
				old := u["old_str"].(string)
				if old == "" || strings.Count(p.content, old) != 1 {
					return "", fmt.Errorf("old_str %q matches %d times", old, strings.Count(p.content, old))
				}
				p.content = strings.Replace(p.content, old, u["new_str"].(string), 1)
			}
		}
		p.content = normalized(p.content)
		n.touch(p)
		return answer(Obj{"page_id": text("page_id")})
	}
	return "", errors.New("unexpected " + name + " " + text("id"))
}

// edit changes a page as the user would in Notion.
func (n *fakeNotion) edit(id, old, new string) {
	n.f.Lock()
	defer n.f.Unlock()
	p := n.rows[id]
	if !strings.Contains(p.content, old) {
		n.f.t.Fatalf("%q not in %q", old, p.content)
	}
	p.content = strings.Replace(p.content, old, new, 1)
	n.touch(p)
}

// only returns the single row of a date.
func (n *fakeNotion) only(date string) (string, *fakePage) {
	n.f.t.Helper()
	ids := []string{}
	for id, p := range n.rows {
		if p.date == date {
			ids = append(ids, id)
		}
	}
	if len(ids) != 1 {
		n.f.t.Fatal(date, "has rows", len(ids))
	}
	return ids[0], n.rows[ids[0]]
}

func (n *fakeNotion) round(db *Store) {
	n.f.t.Helper()
	check(n.f.t, db.notionNow(context.Background()))
}

// settle runs one round and then makes sure that nothing is left to send.
func (n *fakeNotion) settle(db *Store) {
	n.f.t.Helper()
	n.round(db)
	n.writes = nil
	before, _ := json.Marshal(db.s)
	n.round(db)
	n.round(db)
	if after, _ := json.Marshal(db.s); len(n.writes) > 0 || string(after) != string(before) {
		n.f.t.Fatal("not settled", n.writes, string(before), string(after))
	}
}

func notionFixture(t *testing.T) (*fakeNotion, *Store) {
	f, db, opened := fakes(t)
	signIn(t, db, opened, "notion")
	n := &fakeNotion{f: f, parent: "내 페이지", rows: map[string]*fakePage{}}
	f.tool = n.call
	_, e := api(t, db, "notion-pick", Request{Page: "https://www.notion.so/" + fakeParent, Title: "연구"})
	check(t, e)
	t.Cleanup(func() { notionStop(db) })
	return n, db
}

func notionStop(db *Store) {
	db.Lock()
	defer db.Unlock()
	_ = db.notionOff()
}

// another is a second computer signed in to the same account.
func another(t *testing.T, db *Store) *Store {
	other := fixture(t)
	_, e := other.setPersonalLock(false)
	check(t, e)
	l, _ := db.linked("notion")
	g, e := db.stored("notion")
	check(t, e)
	check(t, other.keep("notion", l, g))
	p := other.p
	p.Notion = db.p.Notion
	check(t, other.preferences(p))
	t.Cleanup(func() { notionStop(other) })
	return other
}

func jot(t *testing.T, db *Store, d string, change func(v *Entry)) {
	t.Helper()
	db.Lock()
	defer db.Unlock()
	v := db.s.Entries[d]
	change(&v)
	check(t, db.entry(d, v, ""))
}

func TestNotionSync(t *testing.T) {
	n, db := notionFixture(t)
	work := "첫 줄 a_b *c* <d>\n둘째 줄 $5\n\n  3. 들여 쓴 줄\n# 제목 아님"
	jot(t, db, sample, func(v *Entry) {
		*v = Entry{Work: work, Learn: "배운 것", Tasks: []Task{{"할 일", false}, {"끝낸 일", true}}, Projects: []string{"study"},
			Lectures: []Lecture{{"강의 [1]", "https://example.test/l_1", "2강"}}}
	})
	jot(t, db, "2026-12-01", func(v *Entry) { v.Work = "지난 기록" })
	for _, d := range []string{"2026-11-01", "2026-11-02"} { // more than one page of rows
		jot(t, db, d, func(v *Entry) { v.Work = d })
	}
	check(t, db.notionOn(context.Background()))
	n.settle(db)
	if n.databases != 1 || len(n.rows) != 4 {
		t.Fatal(n.databases, len(n.rows))
	}
	id, row := n.only(sample)
	for _, s := range []string{"## 오늘 한 일", "첫 줄 a_b \\*c\\* \\<d\\>", "- [ ] 할 일", "- [x] 끝낸 일", "## 강의", "2강"} {
		if !strings.Contains(row.content, s) {
			t.Fatalf("%q not in %q", s, row.content)
		}
	}
	if !slices.Equal(row.projects, []string{"기초 공부"}) || strings.Contains(row.content, "## 첨부 자료") {
		t.Fatal(row.projects, row.content)
	}

	// The user adds blocks, formats a line and checks a task in Notion.
	n.edit(id, "배운 것", "배운 것\n**굵은** <span color=\"red\">빨강</span>")
	n.edit(id, "- [ ] 할 일", "- [x] 할 일\n직접 쓴 메모\n<page url=\"https://www.notion.so/x\">자식</page>")
	n.edit(id, "## 오늘 한 일", "<callout>\n\t머리말\n</callout>\n## 오늘 한 일")
	n.rows[id].content += "\n## 내 메모\n건드리지 마세요"
	n.settle(db)
	v := db.s.Entries[sample]
	if v.Work != work || v.Learn != "배운 것\n**굵은** <span color=\"red\">빨강</span>" || !v.Tasks[0].Done || len(v.Tasks) != 2 {
		t.Fatalf("%+v", v)
	}
	// Editing one line leaves the formatted one and the user's blocks as they are.
	jot(t, db, sample, func(v *Entry) {
		v.Learn = strings.Replace(v.Learn, "배운 것", "고친 것", 1)
		v.Tasks = append(v.Tasks, Task{"새 일", false})
		v.Work = strings.Replace(v.Work, "둘째 줄 $5", "둘째 줄 $6", 1)
		v.Projects = []string{"study", "reading"}
	})
	n.settle(db)
	for _, s := range []string{"고친 것", `**굵은** <span color="red">빨강</span>`, "머리말", "직접 쓴 메모", "<page url", "건드리지 마세요", "- [ ] 새 일", `둘째 줄 \$6`} {
		if !strings.Contains(row.content, s) {
			t.Fatalf("%q not in %q", s, row.content)
		}
	}
	if !slices.Equal(row.projects, []string{"기초 공부", "논문 읽기"}) {
		t.Fatal(row.projects)
	}
	// An edited line that was formatted in Notion stays formatted.
	jot(t, db, sample, func(v *Entry) { v.Learn = strings.Replace(v.Learn, "굵은", "더 굵은", 1) })
	n.settle(db)
	if !strings.Contains(row.content, `**더 굵은** <span color="red">빨강</span>`) {
		t.Fatal(row.content)
	}

	// Both sides changed, different lines and then the same one.
	n.edit(id, "고친 것", "Notion에서 고침")
	jot(t, db, sample, func(v *Entry) { v.Work += "\n여기서 더함" })
	n.settle(db)
	if v = db.s.Entries[sample]; !strings.HasPrefix(v.Learn, "Notion에서 고침") || !strings.HasSuffix(v.Work, "여기서 더함") || !strings.Contains(row.content, "여기서 더함") {
		t.Fatalf("%+v %q", v, row.content)
	}
	n.edit(id, "Notion에서 고침", "저쪽 줄")
	jot(t, db, sample, func(v *Entry) { v.Learn = strings.Replace(v.Learn, "Notion에서 고침", "이쪽 줄", 1) })
	n.settle(db)
	for _, s := range []string{"저쪽 줄", "이쪽 줄", "다른 곳에서 따로 고친"} {
		if !strings.Contains(db.s.Entries[sample].Learn, s) || !strings.Contains(row.content, s) {
			t.Fatal(s, db.s.Entries[sample].Learn, row.content)
		}
	}

	// A project of the row that Dayfolio does not have stays.
	n.f.Lock()
	row.projects = append(row.projects, "Notion 전용")
	n.touch(row)
	n.f.Unlock()
	n.settle(db)
	jot(t, db, sample, func(v *Entry) { v.Projects = []string{"reading"} })
	n.settle(db)
	if !slices.Equal(row.projects, []string{"논문 읽기", "Notion 전용"}) || !slices.Equal(db.s.Entries[sample].Projects, []string{"reading"}) {
		t.Fatal(row.projects, db.s.Entries[sample].Projects)
	}

	// Removing headings or every line in Notion does not empty the day.
	before := db.s.Entries["2026-12-01"].Work
	old, _ := n.only("2026-12-01")
	n.edit(old, "## 오늘 한 일\n지난 기록\n", "")
	n.settle(db)
	n.edit(old, "## 배운", "## 오늘 한 일\n## 배운")
	n.settle(db)
	if db.s.Entries["2026-12-01"].Work != before {
		t.Fatal("removed", db.s.Entries["2026-12-01"])
	}

	// A removed page stays removed, and the day stays, until it is edited again.
	n.f.Lock()
	delete(n.rows, old)
	n.f.Unlock()
	n.settle(db)
	if len(n.rows) != 3 || db.s.Entries["2026-12-01"].Work != before {
		t.Fatal(n.rows, db.s.Entries["2026-12-01"])
	}
	jot(t, db, "2026-12-01", func(v *Entry) { v.Work = "다시 씀" })
	n.settle(db)
	_, again := n.only("2026-12-01")
	if !strings.Contains(again.content, "다시 씀") {
		t.Fatal(again.content)
	}

	// Emptying a day leaves its page. Writing again joins both.
	jot(t, db, "2026-11-01", func(v *Entry) { *v = Entry{} })
	n.settle(db)
	_, kept := n.only("2026-11-01")
	if _, here := db.s.Entries["2026-11-01"]; here || !strings.Contains(kept.content, "2026-11-01") {
		t.Fatal("emptied", kept.content)
	}
	jot(t, db, "2026-11-01", func(v *Entry) { v.Work = "새로 씀" })
	n.settle(db)
	for _, s := range []string{"2026-11-01", "새로 씀"} {
		if !strings.Contains(db.s.Entries["2026-11-01"].Work, s) || !strings.Contains(kept.content, s) {
			t.Fatal(s, db.s.Entries["2026-11-01"].Work, kept.content)
		}
	}
	// An emptied day comes back when its page is edited.
	jot(t, db, "2026-11-02", func(v *Entry) { *v = Entry{} })
	n.settle(db)
	back, _ := n.only("2026-11-02")
	n.edit(back, "2026-11-02", "2026-11-02\nNotion에서 더 씀")
	n.settle(db)
	if db.s.Entries["2026-11-02"].Work != "2026-11-02\nNotion에서 더 씀" {
		t.Fatal(db.s.Entries["2026-11-02"])
	}

	// A row added in Notion becomes a day, and a second row of a date joins it.
	n.f.Lock()
	n.add("2026-10-05", "## 오늘 한 일\nNotion에서 만든 날\n## 다음 할 일\n- [ ] 확인", "실험")
	second := n.add(sample, "## 오늘 한 일\n두 번째 행의 글")
	n.f.Unlock()
	n.settle(db)
	v = db.s.Entries["2026-10-05"]
	if v.Work != "Notion에서 만든 날" || len(v.Tasks) != 1 || !slices.Equal(v.Projects, []string{"experiment"}) {
		t.Fatalf("%+v", v)
	}
	if !strings.Contains(db.s.Entries[sample].Work, "두 번째 행의 글") || !strings.Contains(row.content, "두 번째 행의 글") {
		t.Fatal(db.s.Entries[sample].Work, row.content)
	}
	n.edit(second, "두 번째 행의 글", "두 번째 행의 고친 글")
	n.settle(db)
	if !strings.Contains(db.s.Entries[sample].Work, "두 번째 행의 고친 글") || n.rows[second].content != "## 오늘 한 일\n두 번째 행의 고친 글" {
		t.Fatal(db.s.Entries[sample].Work, n.rows[second].content)
	}

	// A page that comes cut off is neither read nor written, one with unknown blocks is only read.
	cut, p := n.only("2026-10-05")
	n.edit(cut, "Notion에서 만든 날", "잘린")
	p.truncated = true
	jot(t, db, "2026-10-05", func(v *Entry) { v.Learn = "여기서" })
	saved := p.content
	n.writes = nil
	n.round(db)
	if p.content != saved || len(n.writes) > 0 || db.s.Entries["2026-10-05"].Work != "Notion에서 만든 날" || db.noting.note == "" {
		t.Fatal("wrote a truncated page", n.writes, db.noting.note)
	}
	p.truncated, p.unknown = false, true
	n.round(db)
	if p.content != saved || len(n.writes) > 0 || db.s.Entries["2026-10-05"].Work != "잘린" || db.s.Entries["2026-10-05"].Learn != "여기서" {
		t.Fatal("unknown blocks", n.writes, p.content, db.s.Entries["2026-10-05"])
	}
	p.unknown = false
	n.settle(db)
	if !strings.Contains(p.content, "## 배운 점과 질문\n여기서") || db.noting.note != "" {
		t.Fatal(p.content, db.noting.note)
	}

	// An empty page is filled with the whole text.
	n.f.Lock()
	n.add("2026-10-06", "")
	n.f.Unlock()
	n.settle(db)
	jot(t, db, "2026-10-06", func(v *Entry) { v.Work = "빈 페이지에" })
	n.settle(db)
	if _, p = n.only("2026-10-06"); !strings.Contains(p.content, "빈 페이지에") {
		t.Fatal(p.content)
	}

	// The lock and an expired sign-in stop it and say why.
	jot(t, db, sample, func(v *Entry) { v.Work += "\n잠긴 동안" })
	n.writes = nil
	_, e := db.setPersonalLock(true)
	check(t, e)
	calls := len(n.f.calls)
	if e = db.notionNow(context.Background()); e == nil || len(n.f.calls) != calls || db.noting.err != lockMessage.Error() {
		t.Fatal("locked", e)
	}
	_, e = db.setPersonalLock(false)
	check(t, e)
	n.f.dead = true
	expire(db, "notion")
	if e = db.notionNow(context.Background()); e == nil || !strings.Contains(e.Error(), "다시 연결") || len(n.writes) > 0 {
		t.Fatal(e, n.writes)
	}

	// Turning it off keeps both sides.
	rows := len(n.rows)
	notionStop(db)
	calls = len(n.f.calls)
	check(t, db.notionNow(context.Background()))
	if len(n.f.calls) != calls || len(n.rows) != rows {
		t.Fatal("off")
	}
}

func TestNotionSecondComputerAndLostAnswers(t *testing.T) {
	n, db := notionFixture(t)
	work := "  들여 쓴 첫 줄\n\n*별* 둘째   "
	for _, d := range []string{sample, "2026-12-02"} {
		jot(t, db, d, func(v *Entry) { *v = Entry{Work: work, Tasks: []Task{{"할 일", true}}, Projects: []string{"study"}} })
	}
	check(t, db.notionOn(context.Background()))
	n.loseCreate = true
	if e := db.notionNow(context.Background()); e == nil || len(n.rows) != 2 {
		t.Fatal(e, len(n.rows))
	}
	n.loseCreate = false
	n.settle(db)
	if len(n.rows) != 2 || db.s.Entries[sample].Work != work {
		t.Fatal("after a lost answer", len(n.rows), db.s.Entries[sample].Work)
	}

	// The second computer has the same journal, from syncing, and finds the database and the rows.
	other := another(t, db)
	for d, v := range db.s.Entries {
		jot(t, other, d, func(x *Entry) { *x = v })
	}
	check(t, other.notionOn(context.Background()))
	n.writes = nil
	n.settle(other)
	if n.databases != 1 || len(n.rows) != 2 || other.s.Entries[sample].Work != work || len(other.s.Entries[sample].Tasks) != 1 {
		t.Fatalf("%d %d %+v", n.databases, len(n.rows), other.s.Entries[sample])
	}
	// One writes, the journals sync, and neither repeats it.
	jot(t, db, sample, func(v *Entry) { v.Work += "\n새 줄" })
	n.settle(db)
	jot(t, other, sample, func(v *Entry) { v.Work = db.s.Entries[sample].Work })
	n.settle(other)
	_, row := n.only(sample)
	if strings.Count(row.content, "새 줄") != 1 || other.s.Entries[sample].Work != db.s.Entries[sample].Work {
		t.Fatal(row.content, other.s.Entries[sample].Work)
	}
}

// Both sides keep adding and removing lines. Nothing that nobody removed is lost, and a second round
// sends nothing.
func TestNotionRandomEdits(t *testing.T) {
	for seed := range uint64(4) {
		n, db := notionFixture(t)
		r := rand.New(rand.NewPCG(seed, 9))
		marks, serial := map[string]bool{}, 0
		line := func() string {
			serial++
			mark := fmt.Sprintf("표%d끝", serial)
			marks[mark] = true
			l := mark + " " + strings.TrimSpace(randomLine(r))
			// A fence or a heading typed in Notion changes what follows it, which is not this test.
			if strings.HasSuffix(l, "```") || strings.HasSuffix(l, "$$") {
				l += " 뒤"
			}
			return l
		}
		forget := func(removed string) {
			for _, m := range regexp.MustCompile(`표[0-9]+끝`).FindAllString(removed, -1) {
				delete(marks, m)
			}
		}
		change := func(list []string) []string {
			switch {
			case len(list) == 0 || r.IntN(3) > 0:
				return slices.Insert(list, r.IntN(len(list)+1), line())
			case r.IntN(2) == 0:
				i := r.IntN(len(list))
				forget(list[i])
				return slices.Delete(list, i, i+1)
			default:
				i := r.IntN(len(list))
				forget(list[i])
				list[i] = line()
				return list
			}
		}
		jot(t, db, sample, func(v *Entry) { v.Work = line() })
		check(t, db.notionOn(context.Background()))
		n.settle(db)
		id, row := n.only(sample)
		for step := range 25 {
			if r.IntN(3) > 0 {
				jot(t, db, sample, func(v *Entry) {
					v.Work = strings.Join(change(lines(v.Work)), "\n")
					if r.IntN(2) == 0 {
						v.Learn = strings.Join(change(lines(v.Learn)), "\n")
					}
				})
			}
			if r.IntN(3) > 0 {
				n.f.Lock()
				page := strings.Split(row.content, "\n")
				at := parsePage(page)[noteWork]
				switch {
				case len(at.at) == 0 || r.IntN(3) > 0:
					i := at.head + 1
					if len(at.at) > 0 && r.IntN(4) > 0 {
						i = at.at[r.IntN(len(at.at))] + 1
					}
					page = slices.Insert(page, i, encodeLines([]string{line()})...)
				default:
					i := at.at[r.IntN(len(at.at))]
					forget(page[i])
					page = slices.Delete(page, i, i+1)
				}
				n.rows[id].content = normalized(strings.Join(page, "\n"))
				n.touch(row)
				n.f.Unlock()
			}
			n.settle(db)
			v := db.s.Entries[sample]
			here := v.Work + "\n" + v.Learn
			for m := range marks {
				if !strings.Contains(here, m) || !strings.Contains(row.content, m) {
					t.Fatalf("seed %d step %d lost %s\nhere %q\nthere %q", seed, step, m, here, row.content)
				}
			}
		}
		notionStop(db)
	}
}
