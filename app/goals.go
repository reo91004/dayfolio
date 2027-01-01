package main

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Goal struct {
	ID     string `json:"id"`
	Period string `json:"period"`
	Text   string `json:"text"`
	Done   bool   `json:"done"`
}

func validGoals(goals []Goal) error {
	ids := map[string]bool{}
	for _, g := range goals {
		period := false
		if len(g.Period) == 7 {
			_, e := time.Parse("2006-01", g.Period)
			period = e == nil
		}
		if len(g.Period) == 10 {
			d, e := time.Parse("2006-01-02", g.Period)
			period = e == nil && d.Weekday() == time.Monday
		}
		if !period || !ident.MatchString(g.ID) || ids[g.ID] || strings.TrimSpace(g.Text) == "" || strings.ContainsFunc(g.Text, unicode.IsControl) {
			return errors.New("목표의 기간과 내용을 확인해 주세요")
		}
		ids[g.ID] = true
	}
	return nil
}

func mergeGoals(base, local, remote []Goal) []Goal {
	key := func(g Goal) string { return g.ID }
	out := mergeList(base, local, remote, key)
	_, old := indexed(base, key)
	_, mine := indexed(local, key)
	_, theirs := indexed(remote, key)
	for i, g := range out {
		b, known := old[g.ID]
		l, here := mine[g.ID]
		r, there := theirs[g.ID]
		if !known || !here || !there {
			continue
		}
		// Checking a goal on one computer must keep its edited wording on another.
		out[i].Text = strings.ReplaceAll(mergeText(b.Text, l.Text, r.Text), "\n", " / ")
		if r.Done == b.Done {
			out[i].Done = l.Done
		}
	}
	return out
}

func (db *Store) saveGoal(v Request) error {
	if v.GoalItem == nil {
		return errors.New("목표를 선택해 주세요")
	}
	g := *v.GoalItem
	// A conflict can preserve two full edits. Checking or deleting the merged item must still work.
	if v.Op == "save" && (v.KnownGoal == nil || g.Text != v.KnownGoal.Text) && utf8.RuneCountInString(g.Text) > 2000 {
		return errors.New("한 목표는 2,000자까지 쓸 수 있습니다")
	}
	if e := validGoals([]Goal{g}); e != nil {
		return e
	}
	n := db.clone()
	n.Goals = slices.Clone(n.Goals)
	i := slices.IndexFunc(n.Goals, func(x Goal) bool { return x.ID == g.ID })
	if v.KnownGoal == nil {
		if v.Op != "save" || i >= 0 {
			return errors.New("목표 목록이 바뀌었습니다. 다시 열어 주세요")
		}
		n.Goals = append(n.Goals, g)
	} else {
		if i < 0 || n.Goals[i] != *v.KnownGoal {
			return errors.New("다른 창에서 목표가 바뀌었습니다. 내용을 복사한 뒤 다시 열어 주세요")
		}
		switch v.Op {
		case "save":
			n.Goals[i] = g
		case "delete":
			n.Goals = slices.Delete(n.Goals, i, i+1)
		default:
			return errors.New("목표 동작을 확인해 주세요")
		}
	}
	return db.commit(n)
}
