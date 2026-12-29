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
		{"", "same", "same", "same"},
		{"아침\n", "아침\n저녁", "아침\n점심", "아침\n점심\n저녁"},
		{"아침", "아침\n저녁", "아침\n점심", "아침\n점심\n저녁"},
		{"a", "a와 b", "a와 c", "a와 c" + mergeLine + "a와 b"},
		{"투여량 미정", "5 mg", "15 mg", "15 mg" + mergeLine + "5 mg"},
		{"", "아침", "아침\n점심", "아침\n점심"},
		{"", "x", "y" + mergeLine + "x", "y" + mergeLine + "x"},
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
