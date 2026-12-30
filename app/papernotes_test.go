package main

import (
	"encoding/json"
	"math/rand"
	"slices"
	"strings"
	"testing"
)

const aNote, aPassage = "note-0123456789ab-abcdefabcdef", "> 고른 문장\n> [a.pdf 3쪽](#pdf-0123456789ab-3-2)"

func TestPaperNotesAreNoItems(t *testing.T) {
	db := fixture(t)
	write(t, db, sample, func(v *Entry) {
		v.Work = "한 일"
		v.Parts = []Part{{ID: "memo", Title: "메모", Text: "글"}, {ID: aNote, Title: "배경지식", Text: aPassage + "\n\n댓글"}, {ID: "cut-0123456789ab-abcdefabcdef", Text: "> 가린 문장"},
			{ID: "cut-0123456789ab-abcdefabcde0", Title: "가림", Text: aPassage + "\n\n내 문장"}} // as two computers can leave it
	})
	db.Lock()
	defer db.Unlock()
	v := db.s.Entries[sample]
	ids := []string{}
	for _, x := range db.s.layout(v) {
		ids = append(ids, x.ID)
	}
	if want := []string{"work", "learn", "tasks", "lectures", "files", "memo"}; !slices.Equal(ids, want) || len(db.s.extras(v)) != 1 {
		t.Fatal(ids, db.s.extras(v))
	}
	if md := noteMD(sample, v, db.s, nil); !strings.Contains(md, "## 논문 주석\n\n### 배경지식\n\n"+aPassage+"\n\n댓글\n") || strings.Contains(md, "## 메모\n\n글\n\n## 배경지식") {
		t.Fatal(md)
	}
	_, e := db.setPersonalLock(false)
	check(t, e)
	text, e := callTool(db.root, true, nil, "read_journal", json.RawMessage(`{"date":"`+sample+`"}`))
	check(t, e)
	var days map[string]struct {
		Sections []Obj
		Notes    []struct{ Label, Text string } `json:"paper_notes"`
	}
	check(t, json.Unmarshal([]byte(text), &days))
	if got := days[sample]; len(got.Sections) != 1 || len(got.Notes) != 3 || got.Notes[1].Label != "가림" || got.Notes[2].Label != "내 말" || got.Notes[0].Label != "배경지식" || !strings.HasSuffix(got.Notes[0].Text, "댓글") {
		t.Fatal(text)
	}
}

func TestPaperNoteOnTwoComputers(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	note := func(comment string) func(*Entry) {
		return func(v *Entry) { v.Parts = []Part{{ID: aNote, Title: "핵심", Text: aPassage + "\n\n" + comment}} }
	}
	write(t, a.Store, sample, note("첫 줄\n끝 줄"))
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	// One adds a line and a label, the other changes another line.
	write(t, a.Store, sample, func(v *Entry) { note("첫 줄\n더한 줄\n끝 줄")(v); v.Parts[0].Title = "방법" })
	write(t, b.Store, sample, note("첫 줄\n끝 줄, 고침"))
	settle(t, a, b)
	want := []Part{{ID: aNote, Title: "방법", Text: aPassage + "\n\n첫 줄\n더한 줄\n끝 줄, 고침"}}
	for _, d := range []*Store{a.Store, b.Store} {
		if got := d.s.Entries[sample].Parts; !slices.Equal(got, want) {
			t.Fatal(got)
		}
	}
	// Both change the same line: both stay, below a passage that is still one.
	write(t, a.Store, sample, note("이쪽"))
	write(t, b.Store, sample, note("저쪽"))
	settle(t, a, b)
	for _, d := range []*Store{a.Store, b.Store} {
		got := d.s.Entries[sample].Parts
		if len(got) != 1 || !strings.HasPrefix(got[0].Text, aPassage+"\n\n") || strings.Count(got[0].Text, "#pdf-") != 1 || !strings.Contains(got[0].Text, "이쪽") || !strings.Contains(got[0].Text, "저쪽") {
			t.Fatal(got)
		}
	}
	// Removed on one and changed on the other, it stays with its passage.
	write(t, a.Store, sample, func(v *Entry) { v.Parts = nil })
	write(t, b.Store, sample, func(v *Entry) { v.Parts[0].Title = "질문" })
	settle(t, a, b)
	for _, d := range []*Store{a.Store, b.Store} {
		if got := d.s.Entries[sample].Parts; len(got) != 1 || got[0].Title != "질문" || !strings.HasPrefix(got[0].Text, aPassage+"\n\n") {
			t.Fatal(got)
		}
	}
	write(t, a.Store, sample, func(v *Entry) { v.Parts = nil })
	settle(t, a, b)
	if _, here := b.s.Entries[sample]; here {
		t.Fatal(b.s.Entries[sample])
	}
}

func TestPaperNotesStayOutOfNotion(t *testing.T) {
	n, db, id, row := synced(t, Entry{Learn: "배움", Parts: []Part{{ID: aNote, Title: "핵심", Text: aPassage + "\n\n댓글"}}})
	if strings.Contains(row.content, "고른 문장") || strings.Contains(row.content, "댓글") || strings.Contains(row.content, "핵심") {
		t.Fatal(row.content)
	}
	n.edit(id, "배움", "배움\nNotion에서 더함")
	n.settle(db)
	v := db.s.Entries[sample]
	if v.Learn != "배움\nNotion에서 더함" || len(v.Parts) != 1 || v.Parts[0].Text != aPassage+"\n\n댓글" {
		t.Fatalf("%+v", v)
	}
	// A day that holds nothing else has no page.
	jot(t, db, "2026-12-28", func(v *Entry) { v.Parts = []Part{{ID: aNote, Title: "질문", Text: aPassage}} })
	n.settle(db)
	for _, p := range n.rows {
		if strings.Contains(p.content, "고른 문장") || p.date == "2026-12-28" {
			t.Fatal(p)
		}
	}
}
