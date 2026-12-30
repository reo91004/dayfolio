package main

import (
	"encoding/json"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func parents(ps []Project) (out []string) {
	for _, p := range ps {
		out = append(out, p.ID+"<"+p.Parent)
	}
	slices.Sort(out)
	return
}

func TestFixParents(t *testing.T) {
	got := parents(fixParents([]Project{{ID: "a", Parent: "b"}, {ID: "b", Parent: "a"}, {ID: "c", Parent: "a"}, {ID: "d", Parent: "gone"}, {ID: "e", Parent: "e"}, {ID: "f", Parent: "c"}}))
	if !slices.Equal(got, []string{"a<", "b<", "c<a", "d<", "e<", "f<c"}) {
		t.Fatal(got)
	}
}

func TestOpenWithBadParent(t *testing.T) {
	db := fixture(t)
	s := db.clone()
	s.Projects[0].Parent, s.Projects[1].Parent, s.Projects[2].Parent = "reading", "study", "gone"
	b, _ := json.Marshal(s)
	check(t, os.WriteFile(db.path("journal.json"), b, 0600))
	again, e := openStore(db.root)
	check(t, e)
	if !slices.Equal(again.s.Projects, firstProjects) {
		t.Fatal(again.s.Projects)
	}
}

func setParent(t *testing.T, d *Store, id, parent string) {
	t.Helper()
	d.Lock()
	defer d.Unlock()
	ps := slices.Clone(d.s.Projects)
	ps[slices.IndexFunc(ps, func(p Project) bool { return p.ID == id })].Parent = parent
	check(t, d.projects(ps))
}

func TestCloudProjectsMovedIntoEachOther(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "x")
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	setParent(t, a.Store, "study", "reading")
	setParent(t, b.Store, "reading", "study")
	settle(t, a, b)
	if !slices.Equal(parents(a.s.Projects), []string{"experiment<", "meeting<", "reading<", "study<"}) || a.s.Entries[sample].Work != "x" {
		t.Fatal(a.s.Projects)
	}
	// One deletes the parent while the other puts a project under it.
	setParent(t, a.Store, "experiment", "meeting")
	b.Lock()
	check(t, b.projects(slices.DeleteFunc(slices.Clone(b.s.Projects), func(p Project) bool { return p.ID == "meeting" })))
	b.Unlock()
	settle(t, a, b)
	if !slices.Equal(parents(a.s.Projects), []string{"experiment<", "reading<", "study<"}) {
		t.Fatal(a.s.Projects)
	}
}

// 1.8.2 reads the list without parents and writes it back under the clock it got.
func TestCloudRecordOfOldVersion(t *testing.T) {
	fakeCloud(t)
	a := newMac(t)
	a.on(t)
	setParent(t, a.Store, "reading", "study")
	a.sync(t)
	own := filepath.Join(a.dir, a.journal.Chain.Root, a.journal.Device, "projects")
	key := cloudKey(a.journal.Chain.Root)
	sealed, e := os.ReadFile(own)
	check(t, e)
	plain, e := key.open("icloud", sealed)
	check(t, e)
	var r cloudRecord
	check(t, json.Unmarshal(plain, &r))
	strip := func(ps []Project) {
		for i := range ps {
			ps[i].Parent = ""
		}
	}
	strip(r.Item.Projects)
	for _, v := range r.Base {
		strip(v.Item.Projects)
	}
	b, _ := json.Marshal(r)
	other := filepath.Join(a.dir, a.journal.Chain.Root, id(), "projects")
	check(t, atom(other, key.seal("icloud", b)))
	vv := a.journal.Days[""].VV
	for range 3 {
		a.sync(t)
	}
	now, e := os.ReadFile(own)
	check(t, e)
	if a.s.Projects[1].Parent != "study" || !a.journal.Days[""].VV.within(vv) || !slices.Equal(now, sealed) {
		t.Fatal(a.s.Projects, vv, a.journal.Days[""].VV)
	}
}

// 1.8.2 reads a day without titles and writes it back under the clock it got.
func TestCloudTitlesAndOldVersion(t *testing.T) {
	fakeCloud(t)
	a := newMac(t)
	a.on(t)
	write(t, a.Store, sample, func(v *Entry) { v.Work, v.WorkTitle, v.LearnTitle = "x", "실험 기록", "읽은 것" })
	a.sync(t)
	own := filepath.Join(a.dir, a.journal.Chain.Root, a.journal.Device, dayName(sample))
	key := cloudKey(a.journal.Chain.Root)
	sealed, e := os.ReadFile(own)
	check(t, e)
	plain, e := key.open("icloud", sealed)
	check(t, e)
	var r cloudRecord
	check(t, json.Unmarshal(plain, &r))
	r.Item.Entry.WorkTitle, r.Item.Entry.LearnTitle = "", ""
	for i := range r.Base {
		r.Base[i].Item.Entry.WorkTitle, r.Base[i].Item.Entry.LearnTitle = "", ""
	}
	b, _ := json.Marshal(r)
	check(t, atom(filepath.Join(a.dir, a.journal.Chain.Root, id(), dayName(sample)), key.seal("icloud", b)))
	vv := a.journal.Days[sample].VV
	for range 3 {
		a.sync(t)
	}
	now, e := os.ReadFile(own)
	check(t, e)
	if v := a.s.Entries[sample]; v.WorkTitle != "실험 기록" || v.LearnTitle != "읽은 것" || v.Work != "x" || !a.journal.Days[sample].VV.within(vv) || !slices.Equal(now, sealed) {
		t.Fatal(v, vv, a.journal.Days[sample].VV)
	}
}
