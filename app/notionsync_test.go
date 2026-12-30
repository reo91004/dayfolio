package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Text that Notion's Markdown could read as something else.
var awkward = []string{"a_b_c", "2*3*4", "**굵게**", "`x_*<y>`", "<tag>", "a < b > c", "$5 and $10", "# 제목 아님", "## 다음 할 일",
	"### 소제목", "#태그", "3. 세 번째", "10) 열", "1.5 mg", "- 항목", "* 별", "+ 더하기", "- [ ] 상자", "> 인용", "---", "___", "===",
	`\`, `a\*b`, "```", "``", "`", "~~취소~~", "~", "[링크](https://example.test/a_b)", "[1] 문헌", "{값}", "a|b", "x^2", "<p />",
	"<empty-block/>", `<span color="red">빨강</span>`, "$$", "![그림](x)", "<page url=x>", "끝\\", " 가운데 ", "한글",
	"https://example.test/a_b", "train.py", "**굵게 `c` 안**", "**(1)**은", "```python"}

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

var (
	fakeLinks  = regexp.MustCompile("\\\\.|`[^`]+`|<code>.*?</code>|<span[^>]*>|\\[(?:[^\\]\\[\\\\]|\\\\.)*\\]\\([^()]*\\)|https?://(?:\\\\[_~*^$]|[^\\s<>()\\[\\]`\\\\])+|\\b[a-z]+\\.py\\b")
	fakeCut    = regexp.MustCompile(`<b>([^<]*)<code>([^<]*)</code>([^<]*)</b>`)
	fakeFences = map[string]string{"```python": "```py", "```": "```javascript"}
)

// normalized rewrites Markdown the way Notion does or may: it writes formatting as tags, makes links
// of addresses and file names, renames languages and empty blocks, and drops empty lines, spacing at
// the ends, indentation outside lists and escapes that are not needed.
func normalized(content string) string {
	in := strings.Split(content, "\n")
	code, out := fenced(in), []string{}
	end := ""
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
			l = fakeLinks.ReplaceAllStringFunc(l, func(m string) string {
				switch {
				case m[0] == '`':
					return "<code>" + m[1:len(m)-1] + "</code>"
				case strings.IndexByte(`\<[`, m[0]) >= 0:
					return m
				case strings.HasPrefix(m, "http"):
					return "[" + m + "](" + strings.ReplaceAll(m, `\`, "") + ")"
				}
				return "[" + m + "](http://" + m + ")"
			})
			l = strings.ReplaceAll(l, "<br>", "<br />")
			l = strings.ReplaceAll(fakeCut.ReplaceAllString(l, "<b>$1</b><b><code>$2</code></b><b>$3</b>"), "<b></b>", "")
		} else {
			t := strings.TrimSpace(l)
			if name := fakeFences[t]; end == "" && name != "" {
				l = name
			}
			if end == "" {
				end = fenceEnd(t)
			} else if t == end {
				end = ""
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
		// Notion joins neighbours that are formatted alike, and a large heading comes back smaller.
		alike := slices.ContainsFunc(text, func(l string) bool {
			return strings.Contains(l, "~~~~") || strings.Contains(l, "****") || mdTitle.MatchString(l)
		})
		if !slices.Equal(got[0].plain, want) && !(alike && slices.Equal(lineKeys(got[0].plain), lineKeys(want))) && !(len(got[0].plain)+len(want) == 0) {
			t.Fatalf("%d: %q\nsent %q\ngot %q", n, text, page, got[0].plain)
		}
		back := parsePage(strings.Split(normalized(strings.Join(page, "\n")), "\n"))
		if !sameLines(lineKeys(back[0].plain), lineKeys(want)) || !slices.Equal(back[1].plain, []string{"뒤"}) {
			t.Fatalf("%d after Notion: %q\ngot %q", n, text, back[0].plain)
		}
		task := Task{strings.TrimSpace(randomLine(r)) + " 일", r.IntN(2) == 0}
		lines := parsePage(append([]string{"## " + noteHeads[2]}, encodeSection(noteTasks, []string{taskText(task)})...))[noteTasks].plain
		if back := textTasks(lines); len(back) != 1 || back[0] != task && !strings.Contains(task.Text, "<br>") && lineKeys([]string{back[0].Text})[0] != lineKeys([]string{task.Text})[0] {
			t.Fatalf("%d task %q %+v", n, task.Text, back)
		}
	}
}

// What Notion gave back on 2026-12-30 for lines that Dayfolio wrote.
func TestNotionRealAnswers(t *testing.T) {
	for _, x := range [][3]string{ // typed, given back, and read as (when not as typed)
		{"**굵게** 뒤", "<b>굵게</b> 뒤", ""},
		{"앞 **굵게 `코드` 안** 뒤", "앞 <b>굵게 </b><b><code>코드</code></b><b> 안</b> 뒤", ""},
		{"~~취소~~ 뒤", "<s>취소</s> 뒤", ""},
		{"`a<b> & c` 코드", "<code>a<b> & c</code> 코드", ""},
		{"**`코드만`**", "<b><code>코드만</code></b>", ""},
		{"``두 겹``", "\\`<code>두 겹</code>\\`", ""},
		{"[**굵은 링크**](https://example.com)", "[<b>굵은 링크</b>](https://example.com)", ""},
		{"https://example.com/plain_url_x 주소", "[https://example.com/plain\\_url\\_x](https://example.com/plain_url_x) 주소", ""},
		{"https://ko.wikipedia.org/wiki/한국어 보기", "[https://ko.wikipedia.org/wiki/한국어](https://ko.wikipedia.org/wiki/%ED%95%9C%EA%B5%AD%EC%96%B4) 보기", ""},
		{"https://en.wikipedia.org/wiki/Go_(game) 보기", "[https://en.wikipedia.org/wiki/Go\\_(game)](<https://en.wikipedia.org/wiki/Go_(game)>) 보기", ""},
		{"https://example.com/a%20b~c?q=*x*#frag.", "[https://example.com/a%20b\\~c?q=\\*x\\*#frag](https://example.com/a%20b~c?q=*x*#frag).", ""},
		{"train.py 와 notes.md", "[train.py](http://train.py) 와 [notes.md](http://notes.md)", ""},
		{"ssh user@server.example.com:/data/run_1", "ssh [user@server.example.com](mailto:user@server.example.com):/data/run\\_1", ""},
		{"**https://example.com/bold**", "[<b>https://example.com/bold</b>](https://example.com/bold)", ""},
		{"**굵게 [링크](https://example.com) 안**", "<b>굵게 </b>[<b>링크</b>](https://example.com)<b> 안</b>", "<b>굵게 </b>[**링크**](https://example.com)<b> 안</b>"},
		{"<b>태그 굵게</b>", "<b>태그 굵게</b>", "**태그 굵게**"},
		{"<code>태그 코드</code>", "\\<code>태그 코드\\</code>", ""},
		{"*기울임*은 이렇게, 2*3*4 와 *p<0.05", "<i>기울임</i>은 이렇게, 2\\*3\\*4 와 \\*p\\<0.05", ""},
		{"글자a<i>붙은</i> 기울임", "글자a<i>붙은</i> 기울임", ""},
		{"*기울임 [링크](https://example.com) 안*", "<i>기울임 </i>[<i>링크</i>](https://example.com)<i> 안</i>", "<i>기울임 </i>[*링크*](https://example.com)<i> 안</i>"},
		{"**결과(1)**는 좋다", "<b>결과(1)</b>는 좋다", ""},
		{"@이름 #태그 :smile:", "@이름 #태그 \\:smile\\:", ""},
		{"  들여 쓴 글 ", "들여 쓴 글", "들여 쓴 글"},
		{"두  칸 띄움", "두  칸 띄움", ""},
		{"토글 제목", "토글 제목<br />", ""},
		{"앞<br>뒤", "앞<br />뒤", ""},
		{"a_b.py", "a\\_[b.py](http://b.py)", ""},
		{"x**2 + y**2", "x\\*\\*2 + y\\*\\*2", ""},
		{"[비디오](https://example.com/v?id=a_b) 3강", "[비디오](https://example.com/v?id=a_b) 3강", ""},
	} {
		want := cmp.Or(x[2], x[0])
		if got := decodeInline(x[1]); got != want {
			t.Errorf("%q reads as %q", x[1], got)
		} else if a, b := lineKeys([]string{x[0]}), lineKeys([]string{got}); a[0] != b[0] {
			t.Errorf("%q is not known again as %q: %q %q", x[0], got, a, b)
		} else if back := decodeInline(encodeInline(got)); back != got {
			t.Errorf("%q written again reads as %q", got, back)
		}
	}
	typed := []string{"```python", "x**2", "```", "```", "``", "```", "뒤"}
	got := []string{"```py", "x**2", "```", "```txt", "``", "```", "뒤"}
	if out := reword(got, typed); !slices.Equal(out, typed) {
		t.Error(out)
	}
	if a, b := lineKeys([]string{"```", "x**2**3", "```"}), lineKeys([]string{"```", "x23", "```"}); slices.Equal(a, b) {
		t.Error("code must count to the letter")
	}
}

// A day written in Notion, as Notion gave it back on 2026-12-30.
func TestNotionBlocks(t *testing.T) {
	content := `제목 위에 쓴 메모

<h2 color="blue">
오늘 한 일
</h2>

Notion에서 쓴 <b>굵은</b> 줄과 <code>eval.py</code>

1. 첫째
   - 안쪽 목록

<callout icon="💡" color="yellow_bg">
콜아웃 글
</callout>

<toggle>
토글 제목

토글 안의 글
</toggle>

| 조건 | 값 |
| --- | --- |
| a | 0.91 |

![그림 설명](https://example.test/logo.png)

<bookmark source="https://example.com">
북마크
</bookmark>

<page url="https://app.notion.com/p/1">
하위 페이지
</page>

## <span color="blue">배운 점과 질문</span>

직접 배운 것

## 다음 할 일

<todo checked="true" color="red">
색 할 일
</todo>

- [ ] 설명 있는 할 일
  <p>
  할 일 아래 글
  </p>

## 내 자유 메모

그대로 둘 글`
	page := pageLines(content)
	is := parsePage(page)
	if strings.Join(page, "\n") != content ||
		!slices.Equal(is[noteWork].plain, []string{"Notion에서 쓴 **굵은** 줄과 `eval.py`", "1. 첫째", "   - 안쪽 목록", "콜아웃 글", "토글 제목", "토글 안의 글", "| 조건 | 값 |", "| --- | --- |", "| a | 0.91 |"}) ||
		!slices.Equal(is[noteLearn].plain, []string{"직접 배운 것"}) || !slices.Equal(is[noteTasks].plain, []string{"- [x] 색 할 일", "- [ ] 설명 있는 할 일"}) {
		t.Fatalf("%q", is)
	}
	now := patchPage(page, noteTasks, is[noteTasks], []string{"- [ ] 색 할 일", "- [ ] 설명 있는 할 일"})
	now = patchPage(now, noteWork, parsePage(now)[noteWork], append(slices.Clone(is[noteWork].plain[:3]), "고친 콜아웃", "토글 제목", "토글 안의 글", "| 조건 | 값 |", "| --- | --- |", "| a | 0.91 |"))
	want := strings.Replace(content, "<todo checked=\"true\" color=\"red\">\n색 할 일\n</todo>", "- [ ] 색 할 일", 1)
	if want = strings.Replace(want, "콜아웃 글", "고친 콜아웃", 1); strings.ReplaceAll(strings.Join(now, "\n"), "\n\n", "\n") != strings.ReplaceAll(want, "\n\n", "\n") {
		t.Fatalf("%s", strings.Join(now, "\n"))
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

// errLost is a call that was carried out although no answer arrives.
var errLost = errors.New("answer lost")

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
	views              map[string]string // the names of the database's views, by address
	trashed            string            // " deleted" while the database is in the trash
	writes             []string
	loseCreate, noRead bool
	// paragraphs makes the fake read Markdown as CommonMark does: lines without an empty line between
	// them are one paragraph, and what comes back has empty lines between the blocks.
	paragraphs bool
	options    []string
	noTags     bool // refuses the multi-select column and its values
	// lose makes a change happen without its answer. typed is added to a page right after a write.
	lose, typed string
	cut         bool          // the reading right after a write comes cut off
	partial     bool          // a refused batch had made its first page already
	queryFails  error         // answers every query
	hang, held  chan struct{} // a fetch reports on held and waits for hang
}

var ownBlock = regexp.MustCompile("^\\s*(#|- |<|\\$\\$|```)")

func (n *fakeNotion) rewrite(content string) string {
	if !n.paragraphs {
		return normalized(content)
	}
	in := strings.Split(content, "\n")
	code, joined := fenced(in), []string{}
	for i, l := range in {
		if i > 0 && !code[i] && !code[i-1] && l != "" && in[i-1] != "" && !ownBlock.MatchString(l) && !ownBlock.MatchString(in[i-1]) {
			joined[len(joined)-1] += " " + l
			continue
		}
		joined = append(joined, l)
	}
	return strings.Join(spread(strings.Split(normalized(strings.Join(joined, "\n")), "\n")), "\n")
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
	for _, s := range projects {
		if !slices.Contains(n.options, s) {
			n.options = append(n.options, s)
		}
	}
	n.touch(p)
	n.rows[id] = p
	return id
}

func (n *fakeNotion) state() string {
	list := []Obj{}
	for _, s := range n.options {
		list = append(list, Obj{"name": s})
	}
	kind := "multi_select"
	if n.noTags {
		kind = ""
	}
	b, _ := json.Marshal(Obj{"name": notionDB, "schema": Obj{"프로젝트": Obj{"name": "프로젝트", "type": kind, "options": list}}})
	return string(b)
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
		case id == fakeSource:
			return answer(Obj{"metadata": Obj{"type": "data_source"}, "text": "<data-source url=\"" + fakeSource + "\" database-url=\"https://app.notion.com/p/" + fakeDB + "\">\n<data-source-state>\n" + n.state() + "\n</data-source-state>"})
		case strings.HasSuffix(id, fakeDB):
			views := ""
			for u, name := range n.views {
				views += "<view url=\"" + u + "\">\n{\"dataSourceUrl\":\"" + fakeSource + "\",\"name\":\"" + name + "\",\"type\":\"table\"}\n</view>\n"
			}
			return answer(Obj{"text": "<database url=\"https://app.notion.com/p/" + fakeDB + "\" inline=\"false\"" + n.trashed + "><data-sources><data-source url=\"" + fakeSource + "\"></data-source></data-sources>\n<views>\n" + views + "</views></database>"})
		case n.noRead:
			return "", errors.New("rate limited")
		case n.hang != nil:
			n.held <- struct{}{}
			<-n.hang
		case n.rows[id] != nil:
			return page(n.rows[id].content, n.rows[id])
		}
	case "notion-create-database":
		if n.noTags && strings.Contains(text("schema"), "MULTI_SELECT") {
			return "", errors.New("invalid schema")
		}
		n.databases++
		n.writes = append(n.writes, "database")
		n.parent += "\n<database icon=\"x\" data-source-url=\"" + fakeSource + "\" inline=\"false\" url=\"https://app.notion.com/p/" + fakeDB + "\">\n" + notionDB + "\n</database>"
		n.views = map[string]string{"view://default": "Default view"}
		return `{"result":` + strconv.Quote("Created database: <database url=\"https://app.notion.com/p/"+fakeDB+"\" inline=\"false\">\n<data-source url=\""+fakeSource+"\">") + "}", nil
	case "notion-create-view":
		if !strings.HasSuffix(text("database_id"), fakeDB) || text("data_source_id") != fakeSource || text("type") != "table" {
			return "", errors.New("no such database")
		}
		u := fmt.Sprintf("view://own-%d", len(n.writes))
		n.writes = append(n.writes, "view")
		n.views[u] = text("name")
		return answer(Obj{"result": "Created view \"" + text("name") + "\" (table) — " + u + "\n\n<view url=\"" + u + "\">\n{}\n</view>"})
	case "notion-update-data-source":
		if n.noTags || text("data_source_id") != fakeSource {
			return "", errors.New("no such column")
		}
		list, ok := strings.CutPrefix(text("statements"), `ALTER COLUMN "프로젝트" SET MULTI_SELECT(`)
		if !ok {
			return "", errors.New("unknown statement")
		}
		n.writes = append(n.writes, "options")
		n.options = nil
		for _, m := range regexp.MustCompile(`'((?:[^']|'')*)'`).FindAllStringSubmatch(list, -1) {
			n.options = append(n.options, strings.ReplaceAll(m[1], "''", "'"))
		}
		for _, p := range n.rows { // an option left out is gone from the pages too
			p.projects = slices.DeleteFunc(p.projects, func(s string) bool { return !slices.Contains(n.options, s) })
		}
		return "Updated", nil
	case "notion-create-pages":
		out := []Obj{}
		for _, x := range args["pages"].([]any) {
			v := x.(map[string]any)
			props := v["properties"].(map[string]any)
			names := []string{}
			tags, _ := props["프로젝트"].([]any)
			if n.noTags && tags != nil {
				if n.partial {
					first := args["pages"].([]any)[0].(map[string]any)
					n.add(first["properties"].(map[string]any)["date:날짜:start"].(string), n.rewrite(first["content"].(string)))
				}
				return "", errors.New("unknown option")
			}
			for _, s := range tags {
				if names = append(names, s.(string)); !slices.Contains(n.options, s.(string)) {
					return "", errors.New("Invalid multi_select value")
				}
			}
			n.writes = append(n.writes, "create "+props["date:날짜:start"].(string))
			id := n.add(props["date:날짜:start"].(string), n.rewrite(v["content"].(string)), names...)
			out = append(out, Obj{"url": "https://www.notion.so/" + id})
		}
		if n.loseCreate || n.lose == "create" {
			return "", errLost
		}
		return answer(Obj{"pages": out})
	case "notion-query-data-sources":
		if n.queryFails != nil {
			return "", n.queryFails
		}
		data := args["data"].(map[string]any)
		if data["mode"] != "view" {
			return "", errors.New("Your workspace has used up its Query Data Source allowance for SQL and rows-mode queries.")
		}
		if n.views[data["view_url"].(string)] != notionViewName {
			return "", errors.New("Database view not found: " + data["view_url"].(string))
		}
		// As the real one: in the order they were made, and rows without a date too.
		ids := slices.Sorted(maps.Keys(n.rows))
		start := 0
		if c, ok := data["start_cursor"].(string); ok {
			start = slices.Index(ids, strings.TrimPrefix(c, "s:"))
		}
		end := min(len(ids), start+int(data["page_size"].(float64)))
		rows := []Obj{}
		for _, id := range ids[start:end] {
			p := n.rows[id]
			row := Obj{"url": "https://app.notion.com/p/" + id, "date:날짜:is_datetime": 0,
				"수정 시각": time.Date(2026, 1, 1, 0, p.edited, 0, 0, time.UTC).Format(time.RFC3339)}
			if p.date != "" {
				row["date:날짜:start"] = p.date
			}
			if len(p.projects) > 0 {
				names, _ := json.Marshal(p.projects)
				row["프로젝트"] = string(names)
			}
			rows = append(rows, row)
		}
		r := Obj{"results": rows, "has_more": end < len(ids)}
		if end < len(ids) {
			r["next_cursor"] = "s:" + ids[end]
		}
		return answer(r)
	case "notion-update-page":
		p := n.rows[text("page_id")]
		if p == nil || args["allow_deleting_content"] != nil {
			return "", errors.New("no such page")
		}
		if n.noTags && text("command") == "update_properties" {
			return "", errors.New("unknown option")
		}
		n.writes = append(n.writes, text("command")+" "+p.date)
		switch text("command") {
		case "replace_content":
			p.content = text("new_str")
		case "update_properties":
			p.projects = nil
			for _, s := range args["properties"].(map[string]any)["프로젝트"].([]any) {
				if !slices.Contains(n.options, s.(string)) {
					return "", errors.New("Invalid multi_select value")
				}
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
		p.content = n.rewrite(p.content)
		if n.typed != "" {
			p.content, n.typed = strings.Replace(p.content, "## 배운", n.typed+"\n\n## 배운", 1), ""
		}
		if n.cut {
			p.truncated = true
		}
		n.touch(p)
		if n.lose == "update" {
			return "", errLost
		}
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
	for _, s := range []string{"## 오늘 한 일", "첫 줄 a_b <i>c</i> \\<d\\>", "- [ ] 할 일", "- [x] 끝낸 일", "## 강의", "2강"} {
		if !strings.Contains(row.content, s) {
			t.Fatalf("%q not in %q", s, row.content)
		}
	}
	if !slices.Equal(row.projects, []string{"기초 공부"}) || strings.Contains(row.content, "## 첨부 자료") {
		t.Fatal(row.projects, row.content)
	}

	// The user adds blocks, formats a line and checks a task in Notion.
	n.edit(id, "배운 것", "배운 것\n**굵은** <span color=\"red\">빨강</span>")
	n.edit(id, "- [ ] 할 일", "- [x] 할 일\n직접 쓴 메모\n<page url=\"https://www.notion.so/x\">\n자식\n</page>")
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
	if !strings.Contains(row.content, `<b>더 굵은</b> <span color="red">빨강</span>`) {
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
	row.projects, n.options = append(row.projects, "Notion 전용"), append(n.options, "Notion 전용")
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
		n.paragraphs = seed%2 == 1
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
					page = slices.Insert(page, i, "", encodeLines([]string{line()})[0], "")
				default:
					i := at.at[r.IntN(len(at.at))]
					forget(page[i])
					page = slices.Delete(page, i, i+1)
				}
				n.rows[id].content = n.rewrite(strings.Join(page, "\n"))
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

func TestNotionReadsManyRows(t *testing.T) {
	n, db := notionFixture(t)
	check(t, db.notionOn(context.Background()))
	day := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range 230 {
		d := day.AddDate(0, 0, i)
		n.f.Lock()
		n.add(d.Format("2006-01-02"), fmt.Sprintf("## 오늘 한 일\n행%d끝", i))
		n.f.Unlock()
	}
	n.f.Lock()
	n.add("", "날짜 없는 행")
	n.f.Unlock()
	rows, e := db.notionRows(context.Background(), db.mirror)
	check(t, e)
	if len(rows) != 230 {
		t.Fatal(len(rows))
	}
	n.round(db)
	all := ""
	for _, v := range db.s.Entries {
		all += v.Work + "\n"
	}
	for i := range 230 {
		if !strings.Contains(all, fmt.Sprintf("행%d끝", i)) {
			t.Fatal("row not read", i)
		}
	}
	// A view removed in Notion is made again, once.
	n.f.Lock()
	n.views = map[string]string{"view://default": "Default view"}
	n.writes = nil
	n.f.Unlock()
	n.round(db)
	n.round(db)
	if !slices.Equal(n.writes, []string{"view"}) {
		t.Fatal(n.writes)
	}
}

func TestNotionTrashedDatabase(t *testing.T) {
	n, db, _, _ := synced(t, Entry{Work: "글"})
	n.trashed, n.parent, n.writes = " deleted", "빈 페이지", nil
	jot(t, db, sample, func(v *Entry) { v.Work = "고친 글" })
	if e := db.notionNow(context.Background()); !errors.Is(e, errTrashed) || len(n.writes) > 0 {
		t.Fatal(e, n.writes)
	}
	notionStop(db)
	check(t, db.notionOff())
	check(t, db.notionOn(context.Background()))
	if n.databases != 2 || !db.mirror.On {
		t.Fatal("turning it on again makes a new database", n.databases)
	}
}

func TestNotionParagraphsAndTags(t *testing.T) {
	n, db := notionFixture(t)
	n.paragraphs = true
	work := "첫 줄\n둘째 줄\n\n```\na\nb\n```\n&lt;는 글자 그대로"
	jot(t, db, sample, func(v *Entry) { *v = Entry{Work: work, Learn: "하나\n둘", Tasks: []Task{{"할 일", false}}} })
	check(t, db.notionOn(context.Background()))
	n.settle(db)
	id, row := n.only(sample)
	if db.mirror.Database != "https://app.notion.com/p/"+fakeDB || !strings.Contains(row.content, "첫 줄\n\n둘째 줄") || !strings.Contains(row.content, "```txt\na\nb\n```") {
		t.Fatalf("%q %q", db.mirror.Database, row.content)
	}
	// What Notion may return: coloured and tag headings, tags around text, hard breaks, entities.
	n.edit(id, "## 오늘 한 일", "## <span color=\"red\">오늘 한 일</span>")
	n.edit(id, "## 배운 점과 질문", "<h2 color=\"blue\">배운 점과 질문</h2>")
	n.edit(id, "## 다음 할 일", "## 다음 할 일 {color=\"gray\"}")
	n.edit(id, "둘\n", "둘\\\n\n<p />\n\n&lt;tag&gt; <u>밑줄</u> <date start=\"2026-12-30\"/>\n\n<quote>인용</quote>\n")
	n.edit(id, "- [ ] 할 일", "<todo checked=\"true\">할 일</todo>")
	for range 3 {
		n.settle(db)
	}
	v := db.s.Entries[sample]
	if v.Work != work || v.Learn != "하나\n둘\n\n<tag> <u>밑줄</u> <date start=\"2026-12-30\"/>\n<quote>인용</quote>" || len(v.Tasks) != 1 || !v.Tasks[0].Done {
		t.Fatalf("%q %q %+v", v.Work, v.Learn, v.Tasks)
	}
	for i := range 3 {
		jot(t, db, sample, func(v *Entry) { v.Learn += fmt.Sprintf("\n더함 %d", i) })
		n.settle(db)
	}
	if got := db.s.Entries[sample].Learn; got != v.Learn+"\n더함 0\n더함 1\n더함 2" {
		t.Fatalf("%q", got)
	}
	jot(t, db, sample, func(v *Entry) { v.Learn = strings.Replace(v.Learn, "밑줄", "새 밑줄", 1) })
	n.settle(db)
	if !strings.Contains(row.content, "<u>새 밑줄</u>") || strings.Count(row.content, "배운 점과 질문") != 1 {
		t.Fatalf("%q", row.content)
	}
}

// The two largest headings divide the day in Notion, so those of the text are smaller there and keep their size here.
func TestNotionKeepsHeadings(t *testing.T) {
	n, db, id, row := synced(t, Entry{Work: "# 큰 제목\n## 작은 제목\n글"})
	if !strings.Contains(row.content, "### 큰 제목\n### 작은 제목\n") {
		t.Fatal(row.content)
	}
	n.edit(id, "### 작은 제목", "사이에 쓴 글\n### 작은 제목")
	n.settle(db)
	if v := db.s.Entries[sample].Work; v != "# 큰 제목\n사이에 쓴 글\n## 작은 제목\n글" {
		t.Fatal(v)
	}
	n.edit(id, "### 작은 제목", "### 고친 제목")
	n.settle(db)
	if v := db.s.Entries[sample].Work; v != "# 큰 제목\n사이에 쓴 글\n### 고친 제목\n글" {
		t.Fatal(v)
	}
}

// A formula written as code has the marks of the other kind of block inside.
func TestNotionFormulaAsCode(t *testing.T) {
	work := "```latex\n$$\nx^2\n$$\n```"
	n, db, id, row := synced(t, Entry{Work: work})
	if !strings.Contains(row.content, work) {
		t.Fatal(row.content)
	}
	n.edit(id, "```latex", "앞 글\n```latex")
	n.settle(db)
	if v := db.s.Entries[sample].Work; v != "앞 글\n"+work {
		t.Fatal(v)
	}
}

// The journal keeps its words although Notion gives them back in its own.
func TestNotionKeepsWording(t *testing.T) {
	work := "train.py 와 https://example.test/a_b\n**굵게 `c` 안** 뒤\n  들여 쓴 줄\n```python\nx = 1\n```\n```\n그냥\n```"
	n, db, id, row := synced(t, Entry{Work: work, Learn: "`코드`", Tasks: []Task{{"**급함** run.py\n둘째 줄", false}}, Projects: []string{"study"}})
	if !slices.Equal(row.projects, []string{"기초 공부"}) || !strings.Contains(row.content, "[train.py](http://train.py)") {
		t.Fatal(row.projects, row.content)
	}
	same := func(db *Store, work string) {
		t.Helper()
		if v := db.s.Entries[sample]; v.Work != work || v.Learn != "`코드`" || len(v.Tasks) != 1 || v.Tasks[0].Text != "**급함** run.py\n둘째 줄" {
			t.Fatalf("%+v", v)
		}
	}
	same(db, work)
	// A change here writes that line only, and a change there brings that line only.
	jot(t, db, sample, func(v *Entry) { v.Work = strings.Replace(v.Work, "뒤", "**(1)**은", 1) })
	n.settle(db)
	work = strings.Replace(work, "뒤", "**(1)**은", 1)
	same(db, work)
	n.edit(id, "그냥\n", "그냥 test.py\n")
	n.settle(db)
	work = strings.Replace(work, "그냥\n", "그냥 test.py\n", 1)
	same(db, work)
	// Bold set here alone is a change, too.
	jot(t, db, sample, func(v *Entry) { v.Work = strings.Replace(v.Work, "들여 쓴", "**들여** 쓴", 1) })
	n.settle(db)
	work = strings.Replace(work, "들여 쓴", "**들여** 쓴", 1)
	if same(db, work); !strings.Contains(row.content, "<b>들여</b> 쓴") {
		t.Fatal(row.content)
	}
	// Another computer with the same journal adds nothing twice.
	other := another(t, db)
	jot(t, other, sample, func(v *Entry) { *v = db.s.Entries[sample] })
	before := row.content
	check(t, other.notionOn(context.Background()))
	n.settle(other)
	if same(other, work); row.content != before {
		t.Fatal(row.content)
	}
	// A new project joins the options, and those already there stay.
	jot(t, db, sample, func(v *Entry) { v.Projects = append(v.Projects, "reading") })
	n.settle(db)
	if !slices.Equal(row.projects, []string{"기초 공부", "논문 읽기"}) || !slices.Equal(n.options, row.projects) || db.noting.note != "" {
		t.Fatal(row.projects, n.options, db.noting.note)
	}
}

func TestNotionRefusedProjects(t *testing.T) {
	n, db := notionFixture(t)
	n.noTags = true
	jot(t, db, sample, func(v *Entry) { *v = Entry{Work: "글", Projects: []string{"study"}} })
	check(t, db.notionOn(context.Background()))
	n.round(db)
	_, row := n.only(sample)
	if !strings.Contains(row.content, "글") || !strings.Contains(db.noting.note, "프로젝트") {
		t.Fatal(row.content, db.noting.note)
	}
	n.settle(db)
	jot(t, db, sample, func(v *Entry) { v.Work, v.Projects = "고친 글", []string{"reading"} })
	n.round(db)
	n.settle(db)
	if !strings.Contains(row.content, "고친 글") || !slices.Equal(db.s.Entries[sample].Projects, []string{"reading"}) || db.noting.note == "" {
		t.Fatal(row.content, db.s.Entries[sample].Projects, db.noting.note)
	}
	// Turning it on again tries the projects once more.
	n.noTags = false
	check(t, db.notionOn(context.Background()))
	n.settle(db)
	if !slices.Equal(row.projects, []string{"논문 읽기"}) || db.noting.note != "" {
		t.Fatal(row.projects, db.noting.note)
	}
}

func synced(t *testing.T, v Entry) (*fakeNotion, *Store, string, *fakePage) {
	n, db := notionFixture(t)
	jot(t, db, sample, func(x *Entry) { *x = v })
	check(t, db.notionOn(context.Background()))
	n.settle(db)
	id, row := n.only(sample)
	return n, db, id, row
}

func TestNotionFurtherRowOnlyAdds(t *testing.T) {
	work := "첫 줄\n둘째 줄"
	n, db, _, row := synced(t, Entry{Work: work, Tasks: []Task{{"할 일", false}}})
	// The user copies the row and, before giving it another date, clears it.
	n.f.Lock()
	copied := n.add(sample, row.content)
	n.f.Unlock()
	n.settle(db)
	n.edit(copied, "첫 줄", "새 날의 글")
	n.edit(copied, "둘째 줄", "")
	n.edit(copied, "- [ ] 할 일", "")
	n.settle(db)
	v := db.s.Entries[sample]
	if v.Work != work+"\n새 날의 글" || len(v.Tasks) != 1 || !strings.Contains(row.content, "둘째 줄") {
		t.Fatalf("%+v %q", v, row.content)
	}
}

func TestNotionEmptiedTextKeepsDayText(t *testing.T) {
	n, db, id, _ := synced(t, Entry{Work: "남을 글", Learn: "배움", Projects: []string{"study"}})
	n.edit(id, "남을 글", "")
	n.edit(id, "배움", "")
	n.settle(db)
	if v := db.s.Entries[sample]; v.Work != "남을 글" || v.Learn != "배움" {
		t.Fatalf("%+v", v)
	}
}

// Items of the user's own go to Notion under a heading of theirs, and never mix with the texts that come back.
func TestNotionFurtherItems(t *testing.T) {
	n, db, id, row := synced(t, Entry{Work: "한 일", Learn: "배움", Projects: []string{"study"},
		Parts: []Part{{ID: "memo", Title: "회의 메모", Text: "첫 메모\n# 메모 속 제목"}, {ID: "none", Title: "빈 항목"}}})
	if !strings.Contains(row.content, "## 추가 항목\n### 회의 메모\n첫 메모") || strings.Contains(row.content, "빈 항목") {
		t.Fatal(row.content)
	}
	n.edit(id, "배움", "배움\nNotion에서 더함")
	jot(t, db, sample, func(v *Entry) { v.Parts[0].Text += "\n둘째 메모" })
	n.settle(db)
	v := db.s.Entries[sample]
	if v.Work != "한 일" || v.Learn != "배움\nNotion에서 더함" || len(v.Tasks) != 0 || v.Parts[0].Text != "첫 메모\n# 메모 속 제목\n둘째 메모" || !strings.Contains(row.content, "둘째 메모") {
		t.Fatalf("%+v\n%s", v, row.content)
	}
	jot(t, db, sample, func(v *Entry) { v.Parts = nil })
	n.settle(db)
	if strings.Contains(row.content, "둘째 메모") || strings.Contains(row.content, "회의 메모") || !strings.Contains(row.content, "Notion에서 더함") {
		t.Fatal(row.content)
	}
}

// A paragraph typed under one of the day's own headings stays, though another item holds the same words.
func TestNotionFurtherItemsOwnLines(t *testing.T) {
	n, db, id, row := synced(t, Entry{Work: "한 일", Parts: []Part{{ID: "lab", Title: "실험", Text: "Run"}, {ID: "orders", Title: "주문", Text: "Done"}}})
	n.edit(id, "Run", "Run\nDone")
	jot(t, db, sample, func(v *Entry) { v.Parts[1].Text = "Sent" })
	n.settle(db)
	lab, orders, _ := strings.Cut(row.content, "### 주문")
	if !strings.Contains(lab, "Run\nDone") || !strings.Contains(orders, "Sent") || strings.Contains(orders, "Done") {
		t.Fatal(row.content)
	}
}

func TestNotionWriteWithoutAnswer(t *testing.T) {
	// Notion rewrites the indentation of what was sent.
	work := "  들여 쓴 줄\n끝"
	for _, how := range []string{"create", "update"} {
		n, db := notionFixture(t)
		jot(t, db, sample, func(v *Entry) { v.Work = work })
		check(t, db.notionOn(context.Background()))
		if how == "update" {
			n.round(db)
			jot(t, db, sample, func(v *Entry) { v.Work += "\n  더한 줄" })
		}
		n.lose = how
		if e := db.notionNow(context.Background()); e == nil {
			t.Fatal(how, "no error")
		}
		n.lose = ""
		jot(t, db, sample, func(v *Entry) { v.Work = strings.Replace(v.Work, "끝", "그 뒤에 고친 끝", 1) })
		n.settle(db)
		_, row := n.only(sample)
		want := strings.Replace(work, "끝", "그 뒤에 고친 끝", 1)
		if how == "update" {
			want += "\n  더한 줄"
		}
		if got := db.s.Entries[sample].Work; got != want || strings.Count(row.content, "들여 쓴 줄") != 1 || !strings.Contains(row.content, "그 뒤에") {
			t.Fatalf("%s %q %q", how, got, row.content)
		}
	}
}

func TestNotionTypedBetweenWriteAndRead(t *testing.T) {
	for _, cut := range []bool{false, true} {
		n, db, _, row := synced(t, Entry{Work: "첫 줄"})
		jot(t, db, sample, func(v *Entry) { v.Work += "\n둘째" })
		n.typed, n.cut = "그 사이 친 줄", cut
		n.round(db)
		n.cut, row.truncated = false, false
		n.settle(db)
		if got := db.s.Entries[sample].Work; got != "첫 줄\n둘째\n그 사이 친 줄" || !strings.Contains(row.content, "그 사이 친 줄") {
			t.Fatalf("%v %q %q", cut, got, row.content)
		}
	}
}

func TestNotionRefusedBatchMakesNoDuplicate(t *testing.T) {
	n, db := notionFixture(t)
	n.noTags, n.partial = true, true
	for _, d := range []string{sample, "2026-12-01"} {
		jot(t, db, d, func(v *Entry) { *v = Entry{Work: d, Projects: []string{"study"}} })
	}
	check(t, db.notionOn(context.Background()))
	n.round(db)
	n.round(db)
	n.only(sample)
	n.only("2026-12-01")
}

func TestNotionOnAgainAfterPassingError(t *testing.T) {
	n, db, _, _ := synced(t, Entry{Work: "글"})
	notionStop(db)
	n.parent = "이름을 바꾼 데이터베이스"
	n.queryFails = errors.New("rate limited")
	if e := db.notionOn(context.Background()); e == nil || n.databases != 1 || db.mirror.On {
		t.Fatal(e, n.databases)
	}
	n.queryFails = errors.New("object_not_found")
	check(t, db.notionOn(context.Background()))
	if n.databases != 2 {
		t.Fatal("a database that is gone is made again", n.databases)
	}
}

func TestNotionAnotherPageTurnsOff(t *testing.T) {
	_, db, _, _ := synced(t, Entry{Work: "글"})
	_, e := api(t, db, "notion-pick", Request{Page: "https://www.notion.so/" + fakeParent, Title: "같은 페이지"})
	check(t, e)
	if !db.mirror.On {
		t.Fatal("the same page turned it off")
	}
	_, e = api(t, db, "notion-pick", Request{Page: "https://www.notion.so/" + strings.Repeat("b", 32), Title: "다른 페이지"})
	check(t, e)
	if db.mirror.On || !strings.Contains(db.noting.note, "껐습니다") {
		t.Fatal(db.mirror.On, db.noting.note)
	}
}

func TestNotionLockDoesNotWait(t *testing.T) {
	n, db, _, _ := synced(t, Entry{Work: "글"})
	jot(t, db, sample, func(v *Entry) { v.Work = "고친 글" })
	n.hang, n.held = make(chan struct{}), make(chan struct{}, 1)
	defer close(n.hang)
	done := make(chan error, 1)
	go func() { done <- db.notionNow(context.Background()) }()
	<-n.held
	start := time.Now()
	_, e := db.setPersonalLock(true)
	check(t, e)
	if e = <-done; e == nil || !strings.Contains(e.Error(), lockMessage.Error()) || time.Since(start) > 5*time.Second {
		t.Fatal(e, time.Since(start))
	}
}
