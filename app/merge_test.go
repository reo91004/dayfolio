package main

import (
	"slices"
	"strings"
	"testing"
)

func TestMergeKeepsBothSides(t *testing.T) {
	for _, c := range [][4]string{
		{"a", "a", "b", "b"},
		{"a", "b", "a", "b"},
		{"a", "", "b", "b"},
		{"a", "b", "", "b"},
		{"첫줄", "", "첫줄\n둘째줄", "둘째줄"},
		{"", "same", "same", "same"},
		{"아침\n", "아침\n저녁", "아침\n점심", "아침\n점심\n저녁"},
		{"아침", "아침\n저녁", "아침\n점심", "아침\n점심\n저녁"},
		{"a", "a와 b", "a와 c", "a와 c\n" + mergeLine + "\na와 b"},
		{"투여량 미정\n끝", "5 mg\n끝", "15 mg\n끝", "15 mg\n" + mergeLine + "\n5 mg\n" + mergeEnd + "\n끝"},
		{"", "아침", "아침\n점심", "아침\n점심"},
		{"", "x", "y", "y\nx"},
		{"", "x", "y\nx", "y\nx"},
		{"1\n2\n3", "1\n2a\n3", "0\n1\n2\n3b", "0\n1\n2a\n3b"},
		{"1\n2\n3", "1\n3", "1\n2\n3\n4", "1\n3\n4"},
		{"1\n2\n3", "1\n3", "1\n2b\n3", "1\n2b\n3"},
		{"A\n", "", "A\nB", "B"},
		{"A\n", "A\nB", "", "B"},
		{"글\n정리", "글\n정리함", "글\n측정\n정리", "글\n측정\n정리함"},
		{"글", "글\n정리함", "글\n측정", "글\n측정\n정리함"},
	} {
		if got := mergeText(c[0], c[1], c[2]); got != c[3] {
			t.Errorf("base %q, here %q, there %q: %q", c[0], c[1], c[2], got)
		}
	}
	task := func(s string, done bool) Task { return Task{s, done} }
	base := []Task{task("read", false), task("write", false), task("again", false), task("again", false)}
	local := []Task{task("read", true), task("again", false), task("again", true), task("mine", false)}
	remote := []Task{task("write", false), task("read", false), task("again", false), task("again", false), task("theirs", false)}
	got := mergeList(base, local, remote, func(t Task) string { return t.Text })
	want := []Task{task("read", true), task("again", false), task("again", true), task("theirs", false), task("mine", false)}
	if !slices.Equal(got, want) {
		t.Fatal(got)
	}
	// Something removed here and changed there stays.
	got = mergeList(base[:1], nil, local[:1], func(t Task) string { return t.Text })
	if !slices.Equal(got, local[:1]) {
		t.Fatal(got)
	}
	lecture := func(s string) []Lecture { return []Lecture{{"강의", "https://example.org", s}} }
	if m := mergeEntry(Entry{Lectures: lecture("")}, Entry{Lectures: lecture("3강")}, Entry{Lectures: lecture("4강")}); len(m.Lectures) != 2 {
		t.Fatal(m.Lectures)
	}
	// The same file attached on both devices stays once.
	f := File{ID: "one", Name: "a.pdf", Kind: "paper", Size: 1, SHA: strings.Repeat("a", 64)}
	g := f
	g.ID = "two"
	if m := mergeEntry(Entry{}, Entry{Files: []File{f}}, Entry{Files: []File{g}}); !slices.Equal(m.Files, []File{g}) {
		t.Fatal(m.Files)
	}
	// Attached again with another name on a device that had not heard of the removal elsewhere.
	if m := mergeEntry(Entry{Files: []File{f}}, Entry{Files: []File{g}}, Entry{}); !slices.Equal(m.Files, []File{g}) {
		t.Fatal(m.Files)
	}
	// The same, while the other device gave the first file a new label.
	again := File{ID: "three", Name: "b.pdf", Kind: "paper", Size: 1, SHA: f.SHA}
	label := f
	label.Kind = "note"
	if m := mergeEntry(Entry{Files: []File{f}}, Entry{Files: []File{again}}, Entry{Files: []File{label}}); !slices.Equal(m.Files, []File{again}) {
		t.Fatal(m.Files)
	}
	// A new label does not bring a removed file back.
	g = f
	g.Kind = "note"
	if m := mergeEntry(Entry{Files: []File{f}}, Entry{Files: []File{g}}, Entry{}); len(m.Files) != 0 {
		t.Fatal(m.Files)
	}
	if m := mergeEntry(Entry{Files: []File{f}}, Entry{Files: []File{g}}, Entry{Files: []File{f}}); !slices.Equal(m.Files, []File{g}) {
		t.Fatal(m.Files)
	}
	// A note that was written meanwhile keeps its paper, whichever side removed it. One that was there does not.
	note := []Part{{ID: "note-aaaaaaaaaaaa-000000000001", Title: "핵심", Text: "> 문장"}}
	with, was, gone := Entry{Files: []File{f}, Parts: note}, Entry{Files: []File{f}}, Entry{}
	for _, m := range []Entry{mergeEntry(was, gone, with), mergeEntry(was, with, gone)} {
		if !slices.Equal(m.Files, []File{f}) || !slices.Equal(m.Parts, note) {
			t.Fatal(m)
		}
	}
	if m := mergeEntry(with, Entry{Parts: note}, with); len(m.Files) != 0 {
		t.Fatal(m.Files)
	}
	other := File{ID: "four", Name: "c.pdf", Kind: "paper", Size: 1, SHA: strings.Repeat("c", 64)}
	if m := mergeEntry(Entry{Files: []File{f, other}}, gone, Entry{Files: []File{f, other}, Parts: note}); !slices.Equal(m.Files, []File{f}) {
		t.Fatal(m.Files)
	}
}

// Any two edits of the same text: nothing that either side added is missing, and an edit that only one
// side made is applied as it is.
func FuzzMergeText(f *testing.F) {
	f.Add("a\nb\nc", "a\nc", "x\na\nb\nc\nd")
	f.Fuzz(func(t *testing.T, base, local, remote string) {
		if got := mergeText(base, base, remote); got != remote {
			t.Fatalf("%q", got)
		}
		if got := mergeText(base, local, base); got != local {
			t.Fatalf("%q", got)
		}
		got := lines(mergeText(base, local, remote))
		for _, side := range [][]string{lines(local), lines(remote)} {
			for _, x := range side {
				if strings.TrimSpace(x) != "" && !slices.Contains(lines(base), x) && !slices.Contains(got, x) {
					t.Fatalf("%q is missing in %q", x, got)
				}
			}
		}
	})
}

func TestSections(t *testing.T) {
	part := func(title, text string, off bool) []Part { return []Part{{"x", title, text, off}} }
	for _, c := range []struct{ base, local, remote, want []Part }{
		{part("a", "1", false), part("b", "1", false), part("a", "1\n2", true), part("b", "1\n2", true)},
		{part("a", "1", false), part("b", "1", false), part("c", "1", false), part("c", "1", false)},
		{part("a", "", false), nil, part("a", "", false), nil},
		{part("a", "", false), nil, part("a", "글", false), part("a", "글", false)},
		{nil, part("", "내 글", false), []Part{{ID: "y", Off: true}}, []Part{{ID: "y", Off: true}, {ID: "x", Text: "내 글"}}},
	} {
		if got := mergeEntry(Entry{Parts: c.base}, Entry{Parts: c.local}, Entry{Parts: c.remote}).Parts; !slices.Equal(got, c.want) {
			t.Fatal(c.local, c.remote, got)
		}
	}
	if !(Entry{Parts: part("a", "", true)}).blank() || (Entry{Parts: part("", "글", false)}).blank() || sameEntry(Entry{Parts: part("a", "", false)}, Entry{}) {
		t.Fatal("blank or same")
	}
	// Projects merge field by field, and a child moved up by a deletion does not outlive its own deletion.
	p, c := Project{ID: "p", Name: "P", Color: "#111111"}, Project{ID: "c", Name: "C", Color: "#222222", Parent: "p"}
	flat, named := c, c
	flat.Parent, named.Name = "", "새 이름"
	if got := mergeProjects([]Project{p, flat}, []Project{p, c}, []Project{p, {ID: "c", Name: "새 이름", Color: "#222222"}}); got[1] != named {
		t.Fatal(got)
	}
	for _, got := range [][]Project{mergeProjects([]Project{p, c}, []Project{flat}, []Project{p}), mergeProjects([]Project{p, c}, []Project{p}, []Project{flat})} {
		if len(got) != 0 {
			t.Fatal(got)
		}
	}

	db := fixture(t)
	db.Lock()
	defer db.Unlock()
	list := slices.Clone(standardSections)
	list[1].Title, list[2].Off = "읽은 것", true
	list = append(list, Section{ID: "own", Title: "내 항목"}, Section{ID: "gone", Title: "지울 항목"})
	check(t, db.sections(list))
	check(t, db.entry(sample, Entry{Work: "w", Tasks: []Task{{Text: "할 일"}}, Parts: []Part{{ID: "own", Text: "본문"}, {ID: "work", Title: " 실험 기록 "}, {ID: "day", Title: "그날만", Text: "하루"}}}, ""))
	v := db.s.Entries[sample]
	titles := []string{}
	for _, x := range db.s.layout(v) {
		titles = append(titles, x.Title)
	}
	if want := []string{"실험 기록", "읽은 것", "다음 할 일", "강의", "첨부 자료", "내 항목", "지울 항목", "그날만"}; !slices.Equal(titles, want) {
		t.Fatal(titles)
	}
	md := noteMD(sample, v, db.s, nil)
	for _, want := range []string{"## 실험 기록\n\nw", "## 읽은 것\n\n", "## 내 항목\n\n본문", "## 그날만\n\n하루", "- [ ] 할 일"} {
		if !strings.Contains(md, want) {
			t.Fatal(want, md)
		}
	}
	// A removed item stays switched off while a day has text in it, else it is gone.
	check(t, db.sections(nil))
	if got := db.s.Sections; len(got) != 6 || got[5] != (Section{ID: "own", Title: "내 항목", Off: true}) {
		t.Fatal(got)
	}
	for _, bad := range []Entry{{Work: "w", Parts: part(strings.Repeat("가", 41), "", false)}, {Work: "w", Parts: part("두\n줄", "", false)}, {Work: "w", Parts: []Part{{ID: "x"}, {ID: "x"}}}} {
		if db.entry(sample, bad, "") == nil {
			t.Fatal(bad)
		}
	}
	if db.sections([]Section{{ID: "work", Title: "하나만"}}) == nil || db.sections(append(slices.Clone(standardSections), Section{ID: "e", Title: ""})) == nil {
		t.Fatal("bad list")
	}
}
