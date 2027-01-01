package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

const anOutline = "# 공개키 암호\n1. 보안 모델 [p.3](#pdf-0123456789ab-3)\n   1. IND-CPA"

func TestOutlineIsNoItemOfItsDay(t *testing.T) {
	db := fixture(t)
	p := db.s.Projects[0]
	write(t, db, sample, func(v *Entry) {
		v.Work = "한 일"
		v.Parts = []Part{{ID: "memo", Title: "메모", Text: "글"}, {ID: "outline-" + p.ID, Title: "목차표", Text: anOutline}, {ID: "outline-" + p.ID + "_0123456789ab", Title: "증명 기법", Text: "# 귀류법"}, {ID: "outline-all", Title: "목차표", Text: "# 두루"}, {ID: "outline-gone", Title: "목차표", Text: " \n"}}
	})
	db.Lock()
	defer db.Unlock()
	v := db.s.Entries[sample]
	for _, x := range db.s.layout(v) {
		if strings.HasPrefix(x.ID, "outline-") {
			t.Fatal(x)
		}
	}
	if x := db.s.extras(v); len(x) != 1 {
		t.Fatal(x)
	}
	if md := noteMD(sample, v, db.s, nil); !strings.HasSuffix(md, "\n## 목차표 · "+p.Name+"\n\n"+anOutline+"\n\n## 증명 기법 · "+p.Name+"\n\n# 귀류법\n\n## 목차표\n\n# 두루\n") {
		t.Fatal(md)
	}
	_, e := db.setPersonalLock(false)
	check(t, e)
	text, e := callTool(db.root, true, nil, "read_journal", json.RawMessage(`{"date":"`+sample+`"}`))
	check(t, e)
	var days map[string]struct {
		Sections []Obj
		Outlines []struct{ Project, Title, Text string }
	}
	check(t, json.Unmarshal([]byte(text), &days))
	if got := days[sample]; len(got.Sections) != 1 || !slices.Equal(got.Outlines, []struct{ Project, Title, Text string }{{p.Name, "목차표", anOutline}, {p.Name, "증명 기법", "# 귀류법"}, {"", "목차표", "# 두루"}}) {
		t.Fatal(text)
	}
}

// A body, whose lines begin with nine spaces, is code to Markdown until it stands below the words of its line.
func TestOutlineBodyInMarkdown(t *testing.T) {
	const b = "         "
	if got := outlineMarkdown("12) 가\n" + b + "나"); got != "12) 가\n\n    나" {
		t.Fatalf("%q", got)
	}
	text := "# 가\n" + b + "나\n" + b + "  다\n1. 라\n" + b + "| 마 |\n   1. 바\n" + b + "사\n      - 아\n" + b + "자\n---\n# 차"
	if got, want := outlineMarkdown(text), "# 가\n\n나\n  다\n1. 라\n\n   | 마 |\n   1. 바\n\n      사\n      - 아\n\n        자\n\n---\n# 차"; got != want {
		t.Fatalf("%q", got)
	}
}

func TestOutlineStaysOutOfNotion(t *testing.T) {
	outline := Part{ID: "outline-all", Title: "목차표", Text: anOutline}
	n, db, id, row := synced(t, Entry{Learn: "배움", Parts: []Part{outline}})
	if strings.Contains(row.content, "보안 모델") || strings.Contains(row.content, "목차표") {
		t.Fatal(row.content)
	}
	n.edit(id, "배움", "배움\nNotion에서 더함")
	n.settle(db)
	if v := db.s.Entries[sample]; v.Learn != "배움\nNotion에서 더함" || !slices.Equal(v.Parts, []Part{outline}) {
		t.Fatalf("%+v", v)
	}
}
