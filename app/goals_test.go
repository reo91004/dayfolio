package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestGoalsSaveAndBackup(t *testing.T) {
	db := fixture(t)
	g := Goal{"week-a", "2026-12-28", "관측 기록 대조", false}
	check(t, db.saveGoal(Request{Op: "save", GoalItem: &g}))
	if len(db.s.Entries) != 0 {
		t.Fatal("goals created a day")
	}
	before := g
	g.Done = true
	check(t, db.saveGoal(Request{Op: "save", GoalItem: &g, KnownGoal: &before}))
	if e := db.saveGoal(Request{Op: "delete", GoalItem: &before, KnownGoal: &before}); e == nil {
		t.Fatal("stale edit removed a changed goal")
	}
	reopened, e := openStore(db.root)
	check(t, e)
	if !slices.Equal(reopened.s.Goals, []Goal{g}) {
		t.Fatal(reopened.s.Goals)
	}
	saved, _, e := db.backup(t.TempDir(), "goals")
	check(t, e)
	check(t, db.saveGoal(Request{Op: "delete", GoalItem: &g, KnownGoal: &g}))
	f, e := os.Open(saved)
	check(t, e)
	defer f.Close()
	_, _, e = db.restore(f)
	check(t, e)
	if !slices.Equal(db.s.Goals, []Goal{g}) || len(db.s.Entries) != 0 {
		t.Fatal(db.s)
	}
	_, e = db.setPersonalLock(false)
	check(t, e)
	text, e := callTool(db.root, true, nil, "read_journal", json.RawMessage(`{"date":"2026-12-28"}`))
	check(t, e)
	if strings.Contains(text, g.Text) {
		t.Fatal("period goal exposed through daily journal")
	}
	raw, e := os.ReadFile(db.path("journal.json"))
	check(t, e)
	check(t, os.Remove(db.path("journal.json")))
	check(t, os.Mkdir(db.path("journal.json"), 0700))
	changed := g
	changed.Text = "저장 실패"
	if e = db.saveGoal(Request{Op: "save", GoalItem: &changed, KnownGoal: &g}); e == nil {
		t.Fatal("write succeeded to directory")
	}
	if db.s.Goals[0] != g {
		t.Fatal("failed write replaced memory")
	}
	check(t, os.Remove(db.path("journal.json")))
	check(t, os.WriteFile(db.path("journal.json"), raw, 0600))
}

func TestConcurrentLongGoals(t *testing.T) {
	db := fixture(t)
	g := Goal{"month", "2027-01", "기존 목표", false}
	l, r := g, g
	l.Text, r.Text = strings.Repeat("가", 1100), strings.Repeat("나", 1100)
	n := db.clone()
	n.Goals = mergeGoals([]Goal{g}, []Goal{l}, []Goal{r})
	check(t, db.commit(n))
	old := n.Goals[0]
	if !strings.Contains(old.Text, l.Text) || !strings.Contains(old.Text, r.Text) {
		t.Fatal("one edit was lost")
	}
	done := old
	done.Done = true
	check(t, db.saveGoal(Request{Op: "save", GoalItem: &done, KnownGoal: &old}))
	check(t, db.saveGoal(Request{Op: "delete", GoalItem: &done, KnownGoal: &done}))
	if db.saveGoal(Request{Op: "save", GoalItem: &old}) == nil {
		t.Fatal("accepted oversized new text")
	}
}

func TestGoalsValidationAndMerge(t *testing.T) {
	for _, p := range []string{"2027-01", "2026-12-28", "2027-01-04"} {
		check(t, validGoals([]Goal{{ID: "a", Period: p, Text: "goal"}}))
	}
	for _, p := range []string{"2027-13", "2027-01-01", "../../x", "2027-02-29"} {
		if validGoals([]Goal{{ID: "a", Period: p, Text: "goal"}}) == nil {
			t.Fatal(p)
		}
	}
	a := Goal{"a", "2027-01", "A", false}
	b := Goal{"b", "2027-01", "B", false}
	done := a
	done.Done = true
	merged := mergeGoals([]Goal{a}, []Goal{done}, []Goal{a, b})
	if !slices.Contains(merged, done) || !slices.Contains(merged, b) {
		t.Fatal(merged)
	}
	renamed := a
	renamed.Text = "A revised"
	both := mergeGoals([]Goal{a}, []Goal{done}, []Goal{renamed})
	if len(both) != 1 || !both[0].Done || both[0].Text != "A revised" {
		t.Fatal(both)
	}
	kept := restore(journalItem{V: 2}, journalItem{Goals: []Goal{done}})
	if !slices.Equal(kept.Goals, []Goal{done}) {
		t.Fatal(kept)
	}
	dropped := restore(journalItem{V: 3}, journalItem{Goals: []Goal{done}})
	if len(dropped.Goals) != 0 {
		t.Fatal("new version deletion ignored")
	}
	for _, v := range []int{0, 2} {
		old := cloudRecord{Item: journalItem{V: v}, cloudDay: cloudDay{VV: clock{"a": 2}}}
		known := cloudRecord{Item: journalItem{V: 3, Goals: []Goal{a}}, cloudDay: cloudDay{VV: clock{"a": 1}}}
		if !slices.Equal(fold([]cloudRecord{known, old}, "other", nil).Item.Goals, []Goal{a}) {
			t.Fatal("older cloud write lost goal")
		}
	}
}

func TestGoalsHubAndCloud(t *testing.T) {
	t.Run("hub", func(t *testing.T) {
		_, ds := devices(t, 2)
		a, b := ds[0], ds[1]
		g := Goal{"a", "2027-01", "Monthly", false}
		check(t, a.saveGoal(Request{Op: "save", GoalItem: &g}))
		turnOn(t, a, "")
		turnOn(t, b, "correct horse")
		exchangeAll(t, a, b)
		if !slices.Equal(b.s.Goals, []Goal{g}) {
			t.Fatal(b.s.Goals)
		}
		done := g
		done.Done = true
		b.Lock()
		check(t, b.saveGoal(Request{Op: "save", GoalItem: &done, KnownGoal: &g}))
		b.Unlock()
		exchangeAll(t, a, b)
		if !slices.Equal(a.s.Goals, []Goal{done}) {
			t.Fatal(a.s.Goals)
		}
		a.Lock()
		check(t, a.saveGoal(Request{Op: "delete", GoalItem: &done, KnownGoal: &done}))
		a.Unlock()
		exchangeAll(t, a, b)
		if len(b.s.Goals) != 0 {
			t.Fatal(b.s.Goals)
		}
	})
	t.Run("icloud", func(t *testing.T) {
		fakeCloud(t)
		a, b := newMac(t), newMac(t)
		g := Goal{"w", "2026-12-28", "Weekly", false}
		check(t, a.saveGoal(Request{Op: "save", GoalItem: &g}))
		a.on(t)
		b.on(t)
		settle(t, a, b)
		if !slices.Equal(b.s.Goals, []Goal{g}) {
			t.Fatal(b.s.Goals)
		}
		b.use()
		b.Lock()
		check(t, b.saveGoal(Request{Op: "delete", GoalItem: &g, KnownGoal: &g}))
		b.Unlock()
		settle(t, a, b)
		if len(a.s.Goals) != 0 {
			t.Fatal(a.s.Goals)
		}
	})
}

func TestMeetingDay(t *testing.T) {
	db := fixture(t)
	if db.p.MeetingDay != nil {
		t.Fatal(db.p.MeetingDay)
	}
	for _, day := range []int{-1, 0, 4, 6} {
		p := db.p
		p.MeetingDay = &day
		check(t, db.preferences(p))
		b, e := os.ReadFile(filepath.Join(db.root, "settings.json"))
		check(t, e)
		if !bytes.Contains(b, []byte(`"meetingDay"`)) {
			t.Fatal("meeting not saved")
		}
	}
	bad := 7
	p := db.p
	p.MeetingDay = &bad
	if db.preferences(p) == nil {
		t.Fatal("invalid weekday accepted")
	}
}

func TestGoalsDriveCompaction(t *testing.T) {
	cloud := fakeGoogle(t)
	driveCompact = 2
	a, b := computer(t), computer(t)
	goal := Goal{"month", "2027-01", "보고서 정리", false}
	check(t, a.saveGoal(Request{Op: "save", GoalItem: &goal}))
	cloud.signIn(t, a)
	cloud.signIn(t, b)
	for i := 0; i < 6; i++ {
		changed := goal
		changed.Done = !goal.Done
		a.Lock()
		check(t, a.saveGoal(Request{Op: "save", GoalItem: &changed, KnownGoal: &goal}))
		a.Unlock()
		goal = changed
		syncOnce(t, a)
	}
	exchangeAll(t, a, b)
	c := computer(t)
	cloud.signIn(t, c)
	if !slices.Equal(b.s.Goals, []Goal{goal}) || !slices.Equal(c.s.Goals, []Goal{goal}) {
		t.Fatal(b.s.Goals, c.s.Goals)
	}
}
