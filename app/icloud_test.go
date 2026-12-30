package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeCloud points the iCloud folder into a temporary one and makes this look like a Mac.
func fakeCloud(t *testing.T) {
	t.Helper()
	folder, mac, wait, fetch := cloudFolder, cloudOS, cloudWait, cloudFetch
	cloudFolder, cloudOS, cloudWait = filepath.Join(t.TempDir(), "Dayfolio"), true, 0
	cloudFetch = func(string) {}
	t.Cleanup(func() { cloudFolder, cloudOS, cloudWait, cloudFetch = folder, mac, wait, fetch })
}

// mac is one computer with its own copy of iCloud Drive.
type mac struct {
	*Store
	dir string
}

func newMac(t *testing.T) mac { return mac{computer(t), filepath.Join(t.TempDir(), "Dayfolio")} }

// use points the iCloud folder at this computer's copy. Background work has finished by then.
func (m mac) use() {
	waitFiles(m.Store)
	cloudFolder = m.dir
}
func (m mac) on(t *testing.T) {
	t.Helper()
	m.use()
	_, e := m.syncAPI(context.Background(), Request{Op: "on", Where: "icloud"})
	check(t, e)
	waitFiles(m.Store)
}
func (m mac) sync(t *testing.T) {
	t.Helper()
	m.use()
	syncOnce(t, m.Store)
}

// deliver is iCloud: it carries files from one copy to another. Each arrives with a chance, and some
// only half. A deleted copy loses its files everywhere once its mark has arrived.
func deliver(t *testing.T, r *rand.Rand, from, to mac, chance, half float64) {
	t.Helper()
	gone := map[string]bool{}
	check(t, filepath.WalkDir(from.dir, func(p string, d fs.DirEntry, e error) error {
		if errors.Is(e, os.ErrNotExist) {
			return nil
		}
		if e != nil || d.IsDir() || strings.HasPrefix(d.Name(), ".tmp-") {
			return e
		}
		rel, _ := filepath.Rel(from.dir, p)
		parts := strings.Split(filepath.ToSlash(rel), "/")
		if v, ok := strings.CutSuffix(rel, ".cleared"); ok {
			gone[v] = true
		} else if len(parts) == 3 {
			// A computer's folder has one writer, so only that computer's copy is the latest.
			if parts[1] != "files" && parts[1] != from.journal.Device {
				return nil
			}
		}
		if r.Float64() >= chance {
			return nil
		}
		b, e := os.ReadFile(p)
		check(t, e)
		if r.Float64() < half {
			b = b[:len(b)/2]
		}
		target := filepath.Join(to.dir, rel)
		check(t, os.MkdirAll(filepath.Dir(target), 0700))
		return os.WriteFile(target, b, 0600) // without the slow flush of atom
	}))
	for v := range gone {
		if _, e := os.Stat(filepath.Join(to.dir, v+".cleared")); e == nil {
			check(t, os.RemoveAll(filepath.Join(to.dir, v)))
		}
	}
}

// settle delivers everything and lets every computer sync until nothing changes.
func settle(t *testing.T, list ...mac) {
	t.Helper()
	r := rand.New(rand.NewSource(1))
	for range 4 {
		for _, m := range list {
			m.sync(t)
			for _, to := range list {
				if to.Store != m.Store {
					deliver(t, r, m, to, 1, 0)
				}
			}
		}
	}
	for i, m := range list {
		if !sameState(m.s, list[0].s) {
			t.Fatalf("computer %d differs:\n%v\n%v", i, m.s, list[0].s)
		}
	}
}

func TestCloudSharesTextAndFiles(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "실험 기록")
	a.Lock()
	check(t, a.attach(sample, "paper", "paper.pdf", strings.NewReader("private bytes"), 50))
	check(t, a.projects(append(slices.Clone(a.s.Projects[1:]), Project{"new", "새 주제", "#123456", ""}), nil))
	a.Unlock()
	write(t, a.Store, sample, func(v *Entry) { v.Projects = []string{"new"} })
	work(t, b.Store, "2026-07-02", "다른 기기의 글")
	a.on(t)
	r := rand.New(rand.NewSource(1))
	deliver(t, r, a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	if len(b.s.Entries) != 2 || !slices.Equal(b.s.Entries[sample].Projects, []string{"new"}) || slices.ContainsFunc(b.s.Projects, func(p Project) bool { return p.ID == "study" }) {
		t.Fatal(b.s)
	}
	doc := b.s.Entries[sample].Files[0]
	check(t, verifyObject(b.file("", doc), doc))
	if info := b.syncInfo(); info["where"] != "icloud" || info["on"] != true || info["error"] != "" || info["waiting"] != 0 {
		t.Fatal(info)
	}

	// Both change one day while apart, and one removes the attachment and another day.
	work(t, a.Store, sample, "실험 기록\n연구실에서")
	write(t, b.Store, sample, func(v *Entry) { v.Work = "실험 기록\n집에서"; v.Files = nil })
	work(t, a.Store, "2026-07-02", "")
	// Both merge the same conflict before either hears of the other's merge.
	a.sync(t)
	b.sync(t)
	deliver(t, r, a, b, 1, 0)
	deliver(t, r, b, a, 1, 0)
	a.sync(t)
	b.sync(t)
	settle(t, a, b)
	got := b.s.Entries[sample]
	for _, part := range []string{"실험 기록", "연구실에서", "집에서"} {
		if strings.Count(got.Work, part) != 1 {
			t.Fatal(got.Work)
		}
	}
	if len(got.Files) != 0 || len(b.s.Entries) != 1 {
		t.Fatal(b.s.Entries)
	}

	// An edit against a deletion keeps what was newly written.
	work(t, a.Store, sample, "")
	write(t, b.Store, sample, func(v *Entry) { v.Work += "\n지운 뒤에 쓴 줄" })
	settle(t, a, b)
	if got := a.s.Entries[sample].Work; !strings.Contains(got, "지운 뒤에 쓴 줄") {
		t.Fatal(got)
	}

	// Deleting the copy stops the other computer, and a later copy is not hit by it.
	a.use()
	_, e := a.syncAPI(context.Background(), Request{Op: "clear", Where: "icloud"})
	check(t, e)
	first := b.journal.Vault
	deliver(t, r, a, b, 1, 0)
	a.on(t) // a new copy, which b has not seen
	b.use()
	if e = b.syncNow(context.Background()); !errors.Is(e, errCloudGone) || b.journal.On || len(b.s.Entries) != 1 {
		t.Fatal(e)
	}
	if a.journal.Vault == first {
		t.Fatal("the deleted copy came back")
	}
	deliver(t, r, a, b, 1, 0)
	b.use()
	// Another computer that still knows only the first copy deletes "the copy".
	check(t, b.saveSync(JournalSync{Where: "icloud", Chain: chain{Root: first}, Key: cloudKey(first)}))
	if _, e = b.syncAPI(context.Background(), Request{Op: "clear", Where: "icloud"}); !errors.Is(e, errCloudGone) {
		t.Fatal(e)
	}
	if _, e = os.Stat(filepath.Join(b.dir, a.journal.Vault, a.journal.Device, sample)); e != nil {
		t.Fatal("the newer copy was deleted", e)
	}
	b.on(t)
	settle(t, a, b)
}

// Three computers write, delete and sync, and iCloud delivers some files now and then. In the end all
// have the same journal and nothing is missing that nobody deleted.
func TestCloudNeverLosesText(t *testing.T) {
	for round := range 4 {
		seed := time.Now().UnixNano()
		if round == 0 {
			seed = 1
		}
		t.Run(fmt.Sprint(round), func(t *testing.T) {
			fakeCloud(t)
			r := rand.New(rand.NewSource(seed))
			list := []mac{newMac(t), newMac(t), newMac(t)}
			for _, m := range list {
				m.on(t)
			}
			days := []string{"2026-01-01", "2026-01-02", "2026-01-03"}
			written, deleted := map[string]bool{}, map[string]bool{}
			for i := range 160 {
				m := list[r.Intn(3)]
				day := days[r.Intn(3)]
				word := fmt.Sprintf("<%d>", i)
				switch n := r.Intn(30); {
				case n < 6:
					written[word] = true
					write(t, m.Store, day, func(v *Entry) {
						if r.Intn(2) == 0 {
							v.Work = strings.TrimLeft(v.Work+"\n"+word, "\n")
						} else {
							v.Work = strings.TrimRight(word+"\n"+v.Work, "\n")
						}
					})
				case n < 10:
					written[word] = true
					write(t, m.Store, day, func(v *Entry) { v.Tasks = append(v.Tasks, Task{Text: word}) })
				case n == 10:
					text, _ := json.Marshal(m.s.Entries[day])
					for w := range written {
						if strings.Contains(strings.ReplaceAll(string(text), `\u003c`, "<"), strings.TrimSuffix(w, ">")+`\u003e`) {
							deleted[w] = true
						}
					}
					write(t, m.Store, day, func(v *Entry) { *v = Entry{} })
				case n < 20:
					m.sync(t)
				default:
					deliver(t, r, m, list[r.Intn(3)], 0.6, 0.05)
				}
			}
			settle(t, list...)
			// A computer that joins late gets the same.
			late := newMac(t)
			deliver(t, r, list[0], late, 1, 0)
			late.on(t)
			list = append(list, late)
			settle(t, list...)
			all := ""
			for _, v := range list[0].s.Entries {
				all += v.Work + "\n"
				for _, x := range v.Tasks {
					all += x.Text + "\n"
				}
			}
			twice := 0
			for _, w := range slices.Sorted(maps.Keys(written)) {
				if !deleted[w] && !strings.Contains(all, w) {
					t.Errorf("seed %d: %s is lost", seed, w)
				}
				twice += max(0, strings.Count(all, w)-1)
			}
			t.Log("seed", seed, len(written), "written,", len(deleted), "deleted,", twice, "repeated,", len(all), "bytes")
			if len(all) > 4000 {
				t.Errorf("seed %d: merges keep growing the journal", seed)
			}
		})
	}
}

// Files that iCloud has not downloaded are asked for, and never taken for deleted.
func TestCloudWaitsForDownloads(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "아직 내려받지 않은 글")
	a.Lock()
	check(t, a.attach(sample, "note", "n.md", strings.NewReader("note"), 50))
	a.Unlock()
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	// The way macOS before 14 keeps a file that is only in iCloud.
	held := map[string][]byte{}
	check(t, filepath.WalkDir(b.dir, func(p string, d fs.DirEntry, e error) error {
		if e != nil || d.IsDir() {
			return e
		}
		held[p], e = os.ReadFile(p)
		check(t, e)
		check(t, os.Remove(p))
		return os.WriteFile(filepath.Join(filepath.Dir(p), "."+d.Name()+".icloud"), nil, 0600)
	}))
	asked := []string{}
	cloudFetch = func(p string) { asked = append(asked, p) }
	b.on(t)
	if len(asked) == 0 || len(b.s.Entries) != 0 || b.syncInfo()["waiting"] == 0 {
		t.Fatal(asked, b.s.Entries, b.syncInfo())
	}
	a.sync(t)
	if len(a.s.Entries) != 1 {
		t.Fatal(a.s.Entries)
	}
	cloudFetch = func(p string) {
		if data, ok := held[p]; ok {
			check(t, os.WriteFile(p, data, 0600))
			check(t, os.Remove(filepath.Join(filepath.Dir(p), "."+filepath.Base(p)+".icloud")))
		}
	}
	cloudWait = time.Second
	b.sync(t)
	b.use()
	cloudWait = 0
	if v := b.s.Entries[sample]; v.Work != "아직 내려받지 않은 글" || len(v.Files) != 1 {
		t.Fatal(b.s.Entries, b.syncInfo())
	}
	check(t, verifyObject(b.file("", b.s.Entries[sample].Files[0]), b.s.Entries[sample].Files[0]))
}

// The data folder of one computer goes back to an earlier state, as after a restore of the whole disk.
func TestCloudPutBackData(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "처음")
	a.on(t)
	b.on(t)
	settle(t, a, b)
	old := a.journal.copy()
	state := a.clone()
	work(t, a.Store, sample, "처음\n나중에 쓴 글")
	a.sync(t)
	a.Lock()
	check(t, a.commit(state))
	check(t, a.saveSync(old))
	a.Unlock()
	work(t, a.Store, "2026-07-02", "되돌린 뒤의 글")
	work(t, a.Store, sample, "처음\n되돌린 뒤 고침")
	settle(t, a, b)
	for _, part := range []string{"나중에 쓴 글", "되돌린 뒤 고침"} {
		if !strings.Contains(b.s.Entries[sample].Work, part) {
			t.Fatal(b.s.Entries)
		}
	}
}

// Two computers each made a copy before they heard of one another. They settle on the older one.
func TestCloudTwoCopies(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "먼저")
	a.on(t)
	time.Sleep(1100 * time.Millisecond)
	work(t, b.Store, "2026-07-02", "나중")
	b.Lock()
	check(t, b.attach("2026-07-02", "note", "n.md", strings.NewReader("note"), 50))
	b.Unlock()
	b.on(t)
	settle(t, a, b)
	if a.journal.Vault != b.journal.Vault || len(a.s.Entries) != 2 {
		t.Fatal(a.journal.Vault, b.journal.Vault, a.s.Entries)
	}
	doc := a.s.Entries["2026-07-02"].Files[0]
	check(t, verifyObject(a.file("", doc), doc))
}

// One computer removes a line and the other adds one. Nothing comes twice.
func TestCloudRemoveAndAdd(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "x")
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	work(t, a.Store, sample, "")
	work(t, b.Store, sample, "x\nb")
	b.sync(t) // its file and its journal now have the same version
	settle(t, a, b)
	if got := a.s.Entries[sample].Work; got != "b" {
		t.Fatalf("%q", got)
	}
}

// Each computer goes on with the same day for long while the other hears nothing of it.
func TestCloudLongApart(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "아침에 쓴 글\n지울 줄")
	a.on(t)
	deliver(t, rand.New(rand.NewSource(1)), a, b, 1, 0)
	b.on(t)
	settle(t, a, b)
	for i := range 9 {
		write(t, a.Store, sample, func(v *Entry) { v.Work = strings.TrimSuffix(v.Work, "\n지울 줄") + fmt.Sprintf("\n연구실 %d", i) })
		a.sync(t)
	}
	for i := range 9 {
		write(t, b.Store, sample, func(v *Entry) { v.Work = fmt.Sprintf("이동 중 %d\n", i) + v.Work })
		b.sync(t)
	}
	settle(t, a, b)
	got := a.s.Entries[sample].Work
	if strings.Contains(got, "지울 줄") || strings.Count(got, "아침에 쓴 글") != 1 || strings.Count(got, "연구실") != 9 || strings.Count(got, "이동 중") != 9 {
		t.Fatal(got)
	}
	for _, m := range []mac{a, b} {
		if n := len(m.journal.Days[sample].Base); n > keptBases+2 {
			t.Fatal("old versions pile up", n)
		}
	}
}

// After a restore of the whole disk, the newer file of this computer may still be on its way.
func TestCloudOwnFileOnItsWay(t *testing.T) {
	fakeCloud(t)
	a, b := newMac(t), newMac(t)
	work(t, a.Store, sample, "처음")
	a.on(t)
	b.on(t)
	settle(t, a, b)
	old, state := a.journal.copy(), a.clone()
	work(t, a.Store, sample, "처음\n나중에 쓴 글")
	a.sync(t)
	a.Lock()
	check(t, a.commit(state))
	check(t, a.saveSync(old))
	a.Unlock()
	own := filepath.Join(a.dir, a.journal.Vault, a.journal.Device, sample)
	held := filepath.Join(filepath.Dir(own), "."+sample+".icloud")
	check(t, os.Rename(own, held))
	work(t, a.Store, sample, "처음\n되돌린 뒤 고침")
	a.use()
	if e := a.syncNow(context.Background()); e == nil {
		t.Fatal("wrote without knowing its own newer file")
	}
	check(t, os.Rename(held, own))
	settle(t, a, b)
	for _, part := range []string{"나중에 쓴 글", "되돌린 뒤 고침"} {
		if !strings.Contains(b.s.Entries[sample].Work, part) {
			t.Fatal(b.s.Entries)
		}
	}
	// A broken file of its own does not stay so.
	own = filepath.Join(a.dir, a.journal.Vault, a.journal.Device, sample)
	check(t, os.WriteFile(own, []byte("half"), 0600))
	a.sync(t)
	a.sync(t)
	if n := a.syncInfo()["waiting"]; n != 0 {
		t.Fatal(n)
	}
}

// Turning to another place and back keeps what is known about each, also with three of them.
func TestCloudAndOtherPlaces(t *testing.T) {
	var s JournalSync
	// The file as 1.7.0 wrote it.
	check(t, json.Unmarshal([]byte(`{"Where":"google","On":true,"Seq":7,"Parked":{"Where":"","Seq":3,"Parked":null}}`), &s))
	s = s.at("icloud")
	s.Seq = 9
	if s.at("").Seq != 3 || s.at("google").Seq != 7 || s.at("google").at("").at("icloud").Seq != 9 {
		t.Fatal(s.at("google"))
	}
	n := 0
	for p := s.at("").at("google").at("icloud").at("").Parked; p != nil; p = p.Parked {
		n++
	}
	if n != 2 {
		t.Fatal("parked places repeat", n)
	}

	g := fakeGoogle(t)
	fakeCloud(t)
	a := newMac(t)
	work(t, a.Store, sample, "한 곳")
	g.signIn(t, a.Store)
	root := a.journal.Chain.Root
	a.on(t)
	cloudCopy := a.journal.Vault
	work(t, a.Store, sample, "한 곳\n두 곳")
	a.sync(t)
	_, e := a.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	if a.journal.Chain.Root != root || a.journal.at("icloud").Vault != cloudCopy {
		t.Fatal("a place was forgotten")
	}
	a.on(t)
	if a.journal.Vault != cloudCopy || a.journal.at("google").Chain.Root != root || a.s.Entries[sample].Work != "한 곳\n두 곳" {
		t.Fatal(a.journal, a.s.Entries)
	}
	// Signing out of the lab server leaves iCloud running.
	check(t, a.hubAccount(nil))
	if !a.journal.On || a.journal.Where != "icloud" {
		t.Fatal("signing out stopped iCloud")
	}
	// Deleting the copy of a place that is not in use.
	_, e = a.syncAPI(context.Background(), Request{Op: "clear", Where: "google"})
	check(t, e)
	if !a.journal.On || a.journal.at("google").Chain.Root != "" || len(g.named("")) != 0 {
		t.Fatal(a.journal)
	}
}
