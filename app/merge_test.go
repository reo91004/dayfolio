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

func TestTitles(t *testing.T) {
	titled := func(s string) Entry { return Entry{Work: "x", WorkTitle: s, LearnTitle: s} }
	for _, c := range [][4]string{{"a", "b", "a", "b"}, {"a", "a", "c", "c"}, {"a", "b", "c", "c"}, {"a", "b", "", ""}, {"", "b", "", "b"}} {
		if m := mergeEntry(titled(c[0]), titled(c[1]), titled(c[2])); m.WorkTitle != c[3] || m.LearnTitle != c[3] {
			t.Fatal(c, m)
		}
	}
	if sameEntry(titled("a"), titled("b")) || !(Entry{WorkTitle: "a", LearnTitle: "b"}).blank() {
		t.Fatal("titles")
	}
	md := noteMD(sample, Entry{Work: "w", Learn: "l", WorkTitle: "실험 기록"}, State{}, nil)
	if !strings.Contains(md, "## 실험 기록\n\nw") || !strings.Contains(md, "## 배운 점과 질문\n\nl") {
		t.Fatal(md)
	}
	db := fixture(t)
	db.Lock()
	defer db.Unlock()
	check(t, db.entry(sample, Entry{Work: "w", WorkTitle: "  " + strings.Repeat("가", 40) + " "}, ""))
	if db.s.Entries[sample].WorkTitle != strings.Repeat("가", 40) {
		t.Fatal(db.s.Entries[sample])
	}
	for _, bad := range []string{strings.Repeat("가", 41), "두\n줄", "탭\t칸", "a\u2028b"} {
		if db.entry(sample, Entry{Work: "w", LearnTitle: bad}, "") == nil {
			t.Fatalf("%q", bad)
		}
	}
}
