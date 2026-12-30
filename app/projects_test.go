package main

import (
	"context"
	"encoding/json"
	"math/rand"
	"net/url"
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
	check(t, d.projects(ps, nil))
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
	check(t, b.projects(slices.DeleteFunc(slices.Clone(b.s.Projects), func(p Project) bool { return p.ID == "meeting" }), nil))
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
	b, _ := json.Marshal(r)
	other := filepath.Join(a.dir, a.journal.Chain.Root, id(), "projects")
	check(t, atom(other, key.seal("icloud", asOld(b))))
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

// asOld is an item or record as 1.8.2 writes it back: without the fields it does not know.
func asOld(b []byte) []byte {
	return stripped(b, "parent", "parts", "sections", "Sections", "V", "items")
}
func stripped(b []byte, fields ...string) []byte {
	var v any
	if e := json.Unmarshal(b, &v); e != nil {
		panic(e)
	}
	var strip func(any)
	strip = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			for _, k := range fields {
				delete(v, k)
			}
			for _, x := range v {
				strip(x)
			}
		case []any:
			for _, x := range v {
				strip(x)
			}
		}
	}
	strip(v)
	b, _ = json.Marshal(v)
	return b
}

// filled has all that 1.8.2 would drop.
func filledAll(t *testing.T, d *Store) {
	t.Helper()
	setParent(t, d, "reading", "study")
	d.Lock()
	check(t, d.sections(append(slices.Clone(standardSections), Section{ID: "own", Title: "내 항목"})))
	d.Unlock()
	write(t, d, sample, func(v *Entry) {
		v.Work, v.Parts = "x", []Part{{ID: "own", Text: "지키는 글"}, {ID: "work", Title: "실험 기록"}}
	})
}

func kept(t *testing.T, d *Store) {
	t.Helper()
	v := d.s.Entries[sample]
	if d.s.Projects[1].Parent != "study" || len(d.s.Sections) != 6 || len(v.Parts) != 2 || v.Parts[0].Text != "지키는 글" || v.Parts[1].Title != "실험 기록" {
		t.Fatal(d.s.Projects, d.s.Sections, v)
	}
}

// memory is the place of the server and of Google Drive, held in memory.
type memory struct {
	journalChain
	seq   int64
	items map[string]VaultItem
	key   journalKey
}

func (m *memory) pull(_ context.Context, s JournalSync) (journalPage, error) {
	p := journalPage{ID: "v", Seq: m.seq, Items: map[string]VaultItem{}, Key: WrappedKey{ID: m.key.id()}}
	for k, v := range m.items {
		if v.Seq > s.Seq {
			p.Items[k] = v
		}
	}
	return p, nil
}
func (m *memory) push(_ context.Context, _ JournalSync, _ string, refs []VaultRef, body []byte) (pushed, error) {
	m.seq++
	out := pushed{Seq: m.seq, Saved: map[string]int64{}}
	for _, r := range refs {
		m.items[r.Name], body = VaultItem{Seq: m.seq, Data: slices.Clone(body[:r.Size])}, body[r.Size:]
		out.Saved[r.Name] = m.seq
	}
	return out, nil
}
func (m *memory) with(t *testing.T, d *Store) {
	t.Helper()
	check(t, d.saveSync(JournalSync{On: true, Where: "google", Key: m.key}))
}
func (m *memory) sync(t *testing.T, d *Store) (sent bool) {
	t.Helper()
	check(t, d.pull(context.Background(), m))
	for {
		s, _, e := d.push(context.Background(), m)
		check(t, e)
		if !s {
			return sent
		}
		sent = true
	}
}

// old rewrites an item as 1.8.2 would after a change of its own.
func (m *memory) old(t *testing.T, date string, change func(*journalItem)) {
	t.Helper()
	name := m.key.itemName(date)
	b, e := m.key.open(name, m.items[name].Data)
	check(t, e)
	var v journalItem
	check(t, json.Unmarshal(asOld(b), &v))
	change(&v)
	b, _ = json.Marshal(v)
	m.seq++
	m.items[name] = VaultItem{Seq: m.seq, Data: m.key.seal(name, asOld(b))}
}

func TestOldVersionThroughServer(t *testing.T) {
	m := &memory{items: map[string]VaultItem{}, key: cloudKey("test")}
	a, b := computer(t), computer(t)
	filledAll(t, a)
	m.with(t, a)
	m.sync(t, a)
	m.old(t, "", func(v *journalItem) { v.Projects[0].Name = "새 이름" })
	m.old(t, sample, func(v *journalItem) { v.Entry.Work = "x\n옛 버전에서 쓴 줄" })
	if !m.sync(t, a) {
		t.Fatal("the server's copy was not completed")
	}
	kept(t, a)
	if a.s.Projects[0].Name != "새 이름" || a.s.Entries[sample].Work != "x\n옛 버전에서 쓴 줄" || m.sync(t, a) {
		t.Fatal(a.s.Projects, a.s.Entries[sample])
	}
	m.with(t, b)
	m.sync(t, b)
	kept(t, b)

	// An old version clears the day's text: the further text it never had stays.
	m.old(t, sample, func(v *journalItem) { v.Entry = Entry{} })
	m.sync(t, a)
	if v := a.s.Entries[sample]; v.Work != "" || v.Parts[0].Text != "지키는 글" {
		t.Fatal(v)
	}

	// The first exchange of a computer that moved one of the standard projects keeps its place.
	n := &memory{items: map[string]VaultItem{}, key: cloudKey("other")}
	c, d := computer(t), computer(t)
	work(t, c, "2026-07-02", "y")
	n.with(t, c)
	n.sync(t, c)
	setParent(t, d, "reading", "study")
	write(t, d, sample, func(v *Entry) { v.Work, v.Projects = "z", []string{"reading"} })
	n.with(t, d)
	n.sync(t, d)
	if d.s.Projects[1].Parent != "study" {
		t.Fatal(d.s.Projects)
	}
}

// A Mac with 1.8.2 that joins writes under a newer clock what it read without the new fields.
func TestCloudOldVersionJoins(t *testing.T) {
	fakeCloud(t)
	a := newMac(t)
	filledAll(t, a.Store)
	a.on(t)
	root := filepath.Join(a.dir, a.journal.Chain.Root)
	key, old := cloudKey(a.journal.Chain.Root), id()
	for _, name := range []string{"projects", dayName(sample)} {
		sealed, e := os.ReadFile(filepath.Join(root, a.journal.Device, name))
		check(t, e)
		plain, e := key.open("icloud", sealed)
		check(t, e)
		var r cloudRecord
		check(t, json.Unmarshal(asOld(plain), &r))
		r.VV = r.VV.join(clock{old: 1})
		b, _ := json.Marshal(r)
		check(t, atom(filepath.Join(root, old, name), key.seal("icloud", asOld(b))))
	}
	for range 3 {
		a.sync(t)
	}
	kept(t, a.Store)
	// A computer that joins now gets it all as well.
	b := newMac(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	kept(t, b.Store)
}

// downgraded is the computer after 1.8.2 rewrote what it keeps and this version opened it again.
func downgraded(t *testing.T, d *Store) *Store {
	t.Helper()
	waitFiles(d)
	d.Lock()
	if d.sync.timer != nil {
		d.sync.timer.Stop()
	}
	d.Unlock()
	for _, name := range []string{"journal.json", "sync.json"} {
		b, e := os.ReadFile(d.path(name))
		check(t, e)
		check(t, os.WriteFile(d.path(name), asOld(b), 0600))
	}
	return reopened(t, d)
}

func reopened(t *testing.T, d *Store) *Store {
	t.Helper()
	d, e := openStore(d.root)
	check(t, e)
	t.Cleanup(func() { _ = d.pauseSync(); d.sync.text.Lock(); d.sync.files.Lock() })
	return d
}

// A memo removed on this version travels, unlike one an old version dropped.
func dropMemo(t *testing.T, d *Store) {
	t.Helper()
	write(t, d, sample, func(v *Entry) { v.Parts = v.Parts[1:] })
}

func TestUpgradedLaterSyncKeepsText(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	filledAll(t, a)
	_, e := api(t, a, "connect", Request{Where: "google"})
	check(t, e)
	answer(t, <-g.opened, url.Values{"code": {"good-code"}})
	waitFiles(a)
	g.signIn(t, b)
	exchangeAll(t, a, b)
	kept(t, b)
	b = downgraded(t, b)
	write(t, b, sample, func(v *Entry) { v.Work = "올린 뒤에 고친 글" })
	exchangeAll(t, b, a)
	kept(t, a)
	kept(t, b)
	same(t, a, b)
	seq := b.journal.Seq
	exchangeAll(t, a, b)
	if b.journal.Seq != seq || len(a.unsent())+len(b.unsent()) != 0 || a.s.Entries[sample].Work != "올린 뒤에 고친 글" {
		t.Fatal(seq, b.journal.Seq, a.unsent(), b.unsent())
	}
	// A start of this version does not fetch everything again.
	if b = reopened(t, b); b.journal.Seq != seq {
		t.Fatal("fetched again", b.journal.Seq)
	}
	dropMemo(t, a)
	exchangeAll(t, a, b)
	if v := b.s.Entries[sample]; len(v.Parts) != 1 || v.Parts[0].ID != "work" {
		t.Fatal(v)
	}
}

func TestUpgradedLaterCloudKeepsText(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	filledAll(t, a.Store)
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	kept(t, b.Store)
	// 1.8.2 also wrote b's own files.
	key := cloudKey(b.journal.Chain.Root)
	own, e := filepath.Glob(filepath.Join(b.dir, b.journal.Chain.Root, b.journal.Device, "*"))
	check(t, e)
	for _, name := range own {
		sealed, e := os.ReadFile(name)
		check(t, e)
		plain, e := key.open("icloud", sealed)
		check(t, e)
		check(t, atom(name, key.seal("icloud", asOld(plain))))
	}
	b.Store = downgraded(t, b.Store)
	write(t, b.Store, sample, func(v *Entry) { v.Work = "올린 뒤에 고친 글" })
	b.sync(t)
	deliver(t, rand.New(rand.NewSource(1)), b, a, 1, 0)
	a.sync(t)
	kept(t, a.Store)
	kept(t, b.Store)
	settle(t, a, b)
	kept(t, a.Store)
	files := func() (all string) {
		names, e := filepath.Glob(filepath.Join(b.dir, b.journal.Chain.Root, "*", "*"))
		check(t, e)
		for _, name := range names {
			data, e := os.ReadFile(name)
			check(t, e)
			all += name + string(data)
		}
		return all
	}
	before := files()
	b.sync(t)
	if files() != before || a.s.Entries[sample].Work != "올린 뒤에 고친 글" {
		t.Fatal("written again", a.s.Entries[sample])
	}
	dropMemo(t, a.Store)
	settle(t, a, b)
	if v := b.s.Entries[sample]; len(v.Parts) != 1 || v.Parts[0].ID != "work" {
		t.Fatal(v)
	}
}

// The old version edits and sends a day, and after the upgrade the computer does so before the others have synced.
func TestOldPushThenUpgradeKeepsText(t *testing.T) {
	m := &memory{items: map[string]VaultItem{}, key: cloudKey("test")}
	a, b := computer(t), computer(t)
	filledAll(t, a)
	m.with(t, a)
	m.sync(t, a)
	m.with(t, b)
	m.sync(t, b)
	work(t, b, sample, "옛 버전에서 쓴 글")
	m.sync(t, b)
	m.old(t, sample, func(*journalItem) {}) // as 1.8.2 sent it
	b = downgraded(t, b)
	write(t, b, sample, func(v *Entry) { v.Work = "올린 뒤에 고친 글" })
	m.sync(t, b)
	m.sync(t, a)
	m.sync(t, b)
	for _, d := range []*Store{a, b} {
		kept(t, d)
		if d.s.Entries[sample].Work != "올린 뒤에 고친 글" {
			t.Fatal(d.s.Entries[sample])
		}
	}
	if m.sync(t, a) || m.sync(t, b) {
		t.Fatal("sent again")
	}
}

func TestUpgradedWithoutParts(t *testing.T) {
	m := &memory{items: map[string]VaultItem{}, key: cloudKey("test")}
	a, b := computer(t), computer(t)
	work(t, a, sample, "x")
	work(t, a, "2026-07-02", "y")
	m.with(t, a)
	m.sync(t, a)
	m.with(t, b)
	m.sync(t, b)
	a, b = downgraded(t, a), downgraded(t, b)
	round := func() {
		m.sync(t, a)
		m.sync(t, b)
		m.sync(t, a)
		same(t, a, b)
		seq := m.seq
		if m.sync(t, b) || m.sync(t, a) || m.seq != seq {
			t.Fatal("sent again", a.unsent(), b.unsent())
		}
	}
	round()
	work(t, a, sample, "고침")
	work(t, b, "2026-07-02", "")
	round()
	if len(b.s.Entries) != 1 || b.s.Entries[sample].Work != "고침" {
		t.Fatal(b.s.Entries)
	}
	// A part added to a day whose copy had no format, and removed again.
	write(t, b, sample, func(v *Entry) { v.Parts = []Part{{ID: "memo", Title: "메모", Text: "글"}} })
	round()
	if len(a.s.Entries[sample].Parts) != 1 {
		t.Fatal(a.s.Entries[sample])
	}
	write(t, b, sample, func(v *Entry) { v.Parts = nil })
	round()
	if len(a.s.Entries[sample].Parts) != 0 {
		t.Fatal(a.s.Entries[sample])
	}
}

// oldFiles rewrites what 1.8.2 would have written into the computer's own folder.
func oldFiles(t *testing.T, m mac) {
	t.Helper()
	key := cloudKey(m.journal.Chain.Root)
	own, e := filepath.Glob(filepath.Join(m.dir, m.journal.Chain.Root, m.journal.Device, "*"))
	check(t, e)
	for _, name := range own {
		sealed, e := os.ReadFile(name)
		check(t, e)
		plain, e := key.open("icloud", sealed)
		check(t, e)
		check(t, atom(name, key.seal("icloud", asOld(plain))))
	}
}

func TestCloudOldEditThenUpgradeKeepsText(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	r := rand.New(rand.NewSource(1))
	filledAll(t, a.Store)
	a.on(t)
	deliver(t, r, a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	// What 1.8.2 leaves behind after an edit of its own that a has not read.
	work(t, b.Store, sample, "옛 버전에서 쓴 글")
	b.sync(t)
	oldFiles(t, b)
	b.Store = downgraded(t, b.Store)
	write(t, b.Store, sample, func(v *Entry) { v.Work = "올린 뒤에 고친 글" })
	b.sync(t)
	deliver(t, r, b, a, 1, 0)
	a.sync(t)
	settle(t, a, b)
	for _, d := range []*Store{a.Store, b.Store} {
		kept(t, d)
		if d.s.Entries[sample].Work != "올린 뒤에 고친 글" {
			t.Fatal(d.s.Entries[sample])
		}
	}
}

func TestCloudUpgradedWithoutParts(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "x")
	work(t, a.Store, "2026-07-02", "y")
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	for _, m := range []*mac{&a, &b} {
		oldFiles(t, *m)
		m.Store = downgraded(t, m.Store)
	}
	files := func() (all string) {
		for _, m := range []mac{a, b} {
			names, e := filepath.Glob(filepath.Join(m.dir, m.journal.Chain.Root, "*", "*"))
			check(t, e)
			for _, name := range names {
				data, e := os.ReadFile(name)
				check(t, e)
				all += name + string(data)
			}
		}
		return all
	}
	round := func() {
		settle(t, a, b)
		before := files()
		a.sync(t)
		b.sync(t)
		if files() != before {
			t.Fatal("written again")
		}
	}
	round()
	work(t, a.Store, sample, "고침")
	work(t, b.Store, "2026-07-02", "")
	round()
	if len(b.s.Entries) != 1 || b.s.Entries[sample].Work != "고침" {
		t.Fatal(b.s.Entries)
	}
	write(t, b.Store, sample, func(v *Entry) { v.Parts = []Part{{ID: "memo", Title: "메모", Text: "글"}} })
	round()
	if len(a.s.Entries[sample].Parts) != 1 {
		t.Fatal(a.s.Entries[sample])
	}
	write(t, b.Store, sample, func(v *Entry) { v.Parts = nil })
	round()
	if len(a.s.Entries[sample].Parts) != 0 {
		t.Fatal(a.s.Entries[sample])
	}
}

const paperDay = "template-paper"

func withTemplate() []Section {
	return append(slices.Clone(standardSections), Section{ID: "own", Title: "내 항목", Off: true}, Section{ID: paperDay, Title: "논문 읽는 날", Off: true, Items: "own work"})
}

func TestTemplates(t *testing.T) {
	db := computer(t)
	db.Lock()
	defer db.Unlock()
	check(t, db.sections(withTemplate()))
	shown := func() (ids []string) {
		for _, x := range db.s.layout(db.s.Entries[sample]) {
			ids = append(ids, x.ID)
		}
		return ids
	}
	// A day without text keeps what was chosen for it, and is still no day to send to Notion.
	check(t, db.entry(sample, Entry{Parts: []Part{{ID: paperDay, Off: true}}}, ""))
	if got := shown(); !slices.Equal(got, []string{"own", "work"}) || !db.s.Entries[sample].blank() {
		t.Fatal(got)
	}
	check(t, db.entry(sample, Entry{Learn: "배운 것", Parts: []Part{{ID: paperDay, Off: true}, {ID: "work", Off: true}, {ID: "tasks"}}}, ""))
	if got := shown(); !slices.Equal(got, []string{"own", "learn", "tasks"}) {
		t.Fatal(got)
	}
	// Without the template the day follows the list again.
	check(t, db.sections(itemsOf(withTemplate())))
	if got := shown(); !slices.Equal(got, []string{"learn", "tasks", "lectures", "files"}) {
		t.Fatal(got)
	}
	check(t, db.entry(sample, Entry{}, ""))
	if len(db.s.Entries) != 0 {
		t.Fatal(db.s.Entries)
	}
	if db.sections(append(withTemplate(), Section{ID: "x", Title: "x", Items: "work"})) == nil {
		t.Fatal("bad list")
	}
}

// Both sides changed something else, and each change stays.
func TestMergeTemplatesAndOrder(t *testing.T) {
	list := withTemplate()
	named, longer := slices.Clone(list), slices.Clone(list)
	named[6].Title, longer[6].Items = "논문", "own work learn"
	if got := mergeSections(list, longer, named)[6]; got.Title != "논문" || got.Items != "own work learn" {
		t.Fatal(got)
	}
	ps := []Project{{ID: "a", Name: "가"}, {ID: "b", Name: "나"}, {ID: "c", Name: "다"}}
	moved, renamed := []Project{ps[2], ps[0], ps[1]}, slices.Clone(ps)
	renamed[1].Name = "새 이름"
	for _, got := range [][]Project{mergeProjects(ps, moved, renamed), mergeProjects(ps, renamed, moved)} {
		if !slices.Equal(got, []Project{ps[2], ps[0], renamed[1]}) {
			t.Fatal(got)
		}
	}
	done := func(first, second bool) []Task {
		return []Task{{Text: "A", Done: first}, {Text: "B", Done: second}, {Text: "A"}}
	}
	if got := mergeEntry(Entry{Tasks: done(false, false)}, Entry{Tasks: done(true, false)}, Entry{Tasks: done(false, true)}).Tasks; !slices.Equal(got, done(true, true)) {
		t.Fatal(got)
	}
	// The text was removed here while the title of the item changed there.
	memo := []Part{{ID: "memo", Text: "지운 글"}}
	if got := mergeParts(memo, nil, []Part{{ID: "memo", Title: "메모", Text: "지운 글"}}); !slices.Equal(got, []Part{{ID: "memo", Title: "메모"}}) {
		t.Fatal(got)
	}
	// Two templates were chosen for one day.
	if got := mergeParts(nil, []Part{{ID: paperDay, Off: true}}, []Part{{ID: "template-other", Off: true}}); len(got) != 1 {
		t.Fatal(got)
	}
	// A group is no tag of a day, also when a name in Notion says so.
	s := State{Projects: []Project{{ID: "group-1", Name: "공부"}, {ID: "p", Name: "실험"}}}
	if got := applyDay(s, Entry{}, dayLines(s, Entry{}), []string{"공부", "실험"}).Projects; !slices.Equal(got, []string{"p"}) {
		t.Fatal(got)
	}
}

// Versions 1.8.3 to 1.9 keep a template but not its items, and drop a day that has only parts.
func TestTemplateThroughOldVersion(t *testing.T) {
	as19 := func(b []byte) []byte { return stripped(b, "items") }
	const arranged = "2026-07-03"
	knows := func(d *Store, title string) {
		t.Helper()
		if partIn(d.s.Entries[arranged].Parts, paperDay) < 0 {
			t.Fatal("the day lost its template")
		}
		if i := sectionIn(d.s.Sections, paperDay); i < 0 || d.s.Sections[i].Items != "own work" || d.s.Sections[1].Title != title {
			t.Fatal(d.s.Sections)
		}
	}
	add := func(d *Store) {
		d.Lock()
		defer d.Unlock()
		check(t, d.sections(withTemplate()))
		check(t, d.entry(arranged, Entry{Parts: []Part{{ID: paperDay, Off: true}}}, ""))
	}
	// back19 is what a computer has after it ran 1.9 for a while.
	back19 := func(d *Store) *Store {
		for _, name := range []string{"journal.json", "sync.json"} {
			b, e := os.ReadFile(d.path(name))
			check(t, e)
			var v map[string]any
			check(t, json.Unmarshal(as19(b), &v))
			if name == "sync.json" {
				v["V"] = 2
			} else {
				delete(v["entries"].(map[string]any), arranged)
			}
			b, _ = json.Marshal(v)
			check(t, atom(d.path(name), b))
		}
		return reopened(t, d)
	}

	m := &memory{items: map[string]VaultItem{}, key: cloudKey("test")}
	a, b := computer(t), computer(t)
	add(a)
	m.with(t, a)
	m.sync(t, a)
	m.with(t, b)
	m.sync(t, b)
	b = back19(b)
	m.sync(t, b)
	knows(b, "배운 점과 질문")
	name := m.key.itemName("")
	plain, e := m.key.open(name, m.items[name].Data)
	check(t, e)
	var v journalItem
	check(t, json.Unmarshal(as19(plain), &v))
	v.Sections[1].Title = "읽은 것"
	plain, _ = json.Marshal(v)
	m.seq++
	m.items[name] = VaultItem{Seq: m.seq, Data: m.key.seal(name, plain)}
	m.sync(t, a)
	m.sync(t, b)
	knows(a, "읽은 것")
	knows(b, "읽은 것")
	if m.sync(t, a) || m.sync(t, b) {
		t.Fatal("sent again")
	}

	fakeCloud(t)
	c, d := newMac(t), newMac(t)
	add(c.Store)
	c.on(t)
	deliver(t, rand.New(rand.NewSource(1)), c, d, 1, 0)
	d.on(t)
	settle(t, c, d)
	d.Store = back19(d.Store)
	d.Lock()
	list := slices.Clone(d.s.Sections)
	list[1].Title = "읽은 것"
	check(t, d.sections(list))
	d.Unlock()
	d.sync(t)
	settle(t, c, d)
	knows(c.Store, "읽은 것")
	knows(d.Store, "읽은 것")
}
