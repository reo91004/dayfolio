package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// lossy loses some answers after the server has handled the request.
type lossy struct {
	http.RoundTripper
	lose func() bool
}

func (l lossy) RoundTrip(r *http.Request) (*http.Response, error) {
	res, e := l.RoundTripper.RoundTrip(r)
	if e == nil && l.lose() {
		res.Body.Close()
		return nil, errors.New("lost")
	}
	return res, e
}

// devices starts a server and gives one account n computers that share a password.
func devices(t *testing.T, n int) (*Store, []*Store) {
	t.Helper()
	h := fixture(t)
	_, e := h.hostConfig(Request{Op: "start", Host: "127.0.0.1", Nick: "Owner"})
	check(t, e)
	list := []*Store{}
	for i := range n {
		d := fixture(t)
		list = append(list, d)
		if i == 0 {
			call(t, d, Request{Op: "join", Token: call(t, h, Request{Op: "invite"})["code"].(string)})
			me := call(t, d, Request{Op: "get"})["me"].(string)
			call(t, d, Request{Op: "password", Peer: me, Password: "correct horse"})
		} else {
			call(t, d, Request{Op: "join", Token: call(t, list[0], Request{Op: "pair"})["code"].(string)})
		}
	}
	t.Cleanup(func() {
		for _, d := range list {
			_, _ = d.syncAPI(context.Background(), Request{Op: "off"})
			d.sync.text.Lock()
			d.sync.files.Lock()
		}
		h.hostConfig(Request{Op: "stop"})
	})
	return h, list
}
func turnOn(t *testing.T, d *Store, password string) {
	t.Helper()
	_, e := d.syncAPI(context.Background(), Request{Op: "on", Password: password})
	check(t, e)
}
func exchangeAll(t *testing.T, list ...*Store) {
	t.Helper()
	for range 2 {
		for _, d := range list {
			check(t, d.syncNow(context.Background()))
			waitFiles(d)
		}
	}
}

// waitFiles returns when the attachments of the last exchange are settled.
func waitFiles(d *Store) {
	time.Sleep(5 * time.Millisecond)
	d.sync.files.Lock()
	d.sync.files.Unlock()
}
func write(t *testing.T, d *Store, day string, change func(*Entry)) {
	t.Helper()
	d.Lock()
	defer d.Unlock()
	v := d.s.Entries[day]
	v.Parts, v.Tasks, v.Files, v.Projects = slices.Clone(v.Parts), slices.Clone(v.Tasks), slices.Clone(v.Files), slices.Clone(v.Projects)
	change(&v)
	check(t, d.entry(day, v, ""))
}

func TestHubSyncsOnePersonsDevices(t *testing.T) {
	h, list := devices(t, 2)
	a, b := list[0], list[1]
	write(t, a, sample, func(v *Entry) { v.Work = "비밀 실험 기록"; v.Projects = []string{"study"} })
	a.Lock()
	check(t, a.attach(sample, "paper", "secret-paper.pdf", strings.NewReader("private bytes"), 50))
	a.Unlock()
	write(t, b, "2026-07-02", func(v *Entry) { v.Work = "다른 기기의 글" })
	turnOn(t, a, "")
	if _, e := b.syncAPI(context.Background(), Request{Op: "on"}); e != errNoKey {
		t.Fatal(e)
	}
	if _, e := b.syncAPI(context.Background(), Request{Op: "on", Password: "wrong horse"}); e == nil {
		t.Fatal("a wrong password opened the journal")
	}
	turnOn(t, b, "correct horse")
	exchangeAll(t, a, b)
	if !sameState(a.s, b.s) || len(b.s.Entries) != 2 || b.s.Entries[sample].Work != "비밀 실험 기록" {
		t.Fatal(b.s.Entries)
	}
	doc := b.s.Entries[sample].Files[0]
	check(t, verifyObject(b.file("", doc), doc))

	// The server holds nothing readable.
	check(t, filepath.WalkDir(h.path("hub"), func(p string, d fs.DirEntry, e error) error {
		if e != nil || d.IsDir() {
			return e
		}
		raw, _ := os.ReadFile(p)
		for _, s := range []string{"비밀", "private bytes", "secret-paper", doc.SHA, sample, "correct horse"} {
			if bytes.Contains(raw, []byte(s)) || strings.Contains(p, s) {
				t.Errorf("%q is readable in %s", s, p)
			}
		}
		return nil
	}))

	// Both write on the same day without a connection, and one deletes another day.
	write(t, a, sample, func(v *Entry) { v.Work = "비밀 실험 기록\n연구실에서"; v.Tasks = []Task{{"측정", true}} })
	write(t, b, sample, func(v *Entry) { v.Work = "비밀 실험 기록\n집에서"; v.Files = nil })
	write(t, a, "2026-07-02", func(v *Entry) { *v = Entry{} })
	exchangeAll(t, a, b)
	got := b.s.Entries[sample]
	if !sameState(a.s, b.s) || got.Work != "비밀 실험 기록\n연구실에서\n집에서" || len(got.Tasks) != 1 || len(got.Files) != 0 || len(b.s.Entries) != 1 {
		t.Fatal(b.s.Entries)
	}
	if _, e := os.Stat(a.file("", doc)); e == nil {
		t.Fatal("the removed attachment is still here")
	}
	if files, _ := filepath.Glob(h.path("hub", "journals", "*", "files", "*")); len(files) != 0 {
		t.Fatal("the removed attachment is still on the server", files)
	}

	// Projects: a new one arrives with its day, a deleted one leaves every day.
	a.Lock()
	check(t, a.projects(append(slices.Clone(a.s.Projects[1:]), Project{"new", "새 주제", "#123456", ""}), nil))
	a.Unlock()
	write(t, a, sample, func(v *Entry) { v.Projects = []string{"new"} })
	write(t, b, "2026-07-03", func(v *Entry) { v.Work = "x"; v.Projects = []string{"study"} })
	exchangeAll(t, a, b)
	if !sameState(a.s, b.s) || !slices.Equal(b.s.Entries[sample].Projects, []string{"new"}) || len(b.s.Entries["2026-07-03"].Projects) != 0 {
		t.Fatal(b.s)
	}

	// A device without the key cannot lock the others out of the journal.
	c := fixture(t)
	call(t, c, Request{Op: "join", Token: call(t, a, Request{Op: "pair"})["code"].(string)})
	me := call(t, c, Request{Op: "get"})["me"].(string)
	denied(t, c, Request{Op: "password", Peer: me, Password: "another password"})
	call(t, b, Request{Op: "password", Peer: me, Password: "another password"})
	turnOn(t, c, "another password")
	exchangeAll(t, c)
	if !sameState(c.s, a.s) {
		t.Fatal("the third device differs")
	}

	// Restoring a backup must not delete days elsewhere.
	c.Lock()
	name, _, e := c.backup(t.TempDir(), "x")
	check(t, e)
	c.Unlock()
	write(t, a, "2026-07-04", func(v *Entry) { v.Work = "새 글" })
	exchangeAll(t, a, c)
	f, e := os.Open(name)
	check(t, e)
	c.Lock()
	_, _, e = c.restore(f)
	c.Unlock()
	f.Close()
	check(t, e)
	if c.journal.On || c.s.Entries["2026-07-04"].Work != "" {
		t.Fatal("restore kept syncing")
	}
	turnOn(t, c, "")
	exchangeAll(t, a, b, c)
	if !sameState(c.s, a.s) || a.s.Entries["2026-07-04"].Work != "새 글" {
		t.Fatal("a day was lost")
	}

	// After the server's copy is deleted the others stop instead of filling it again.
	_, e = a.syncAPI(context.Background(), Request{Op: "clear"})
	check(t, e)
	if e = b.syncNow(context.Background()); e == nil || b.journal.On || len(b.s.Entries) != 3 {
		t.Fatal(e)
	}
	call(t, a, Request{Op: "signout"})
	if _, e = a.syncAPI(context.Background(), Request{Op: "on"}); e == nil || a.journal.Key != nil || len(a.s.Entries) != 3 {
		t.Fatal("signed out, but still syncing or without a journal")
	}
}

// A laptop closes right after sending. What another device then makes of that text is not a conflict.
func TestHubSyncAfterALostAnswer(t *testing.T) {
	_, list := devices(t, 2)
	a, b := list[0], list[1]
	write(t, a, sample, func(v *Entry) { v.Work = "처음" })
	turnOn(t, a, "")
	turnOn(t, b, "correct horse")
	exchangeAll(t, a, b)
	c, e := hubClient(hubName, "127.0.0.1:"+hubPort, a.hub().Cert, nil)
	check(t, e)
	calm, n := c.Transport, 0
	c.Transport = lossy{calm, func() bool { n++; return n == 2 }}
	write(t, a, sample, func(v *Entry) { v.Work = "둘째" })
	if a.syncNow(context.Background()) == nil {
		t.Fatal("no answer was lost")
	}
	c.Transport = calm
	check(t, b.syncNow(context.Background()))
	if b.s.Entries[sample].Work != "둘째" {
		t.Fatal("the change did not arrive")
	}
	write(t, b, sample, func(v *Entry) { v.Work = "처음" })
	check(t, b.syncNow(context.Background()))
	write(t, a, sample, func(v *Entry) { v.Learn = "그동안 쓴 글" })
	exchangeAll(t, a, b)
	if got := b.s.Entries[sample]; got.Work != "처음" || got.Learn != "그동안 쓴 글" || !sameState(a.s, b.s) {
		t.Fatal(got)
	}

	// Once the lost change has come back from the server, it must not return after somebody deletes it.
	c.Transport, n = lossy{calm, func() bool { n++; return n == 2 }}, 0
	write(t, a, sample, func(v *Entry) { v.Work = "셋째" })
	if a.syncNow(context.Background()) == nil {
		t.Fatal("no answer was lost")
	}
	c.Transport = calm
	check(t, b.syncNow(context.Background()))
	for i := range 12 {
		write(t, b, sample, func(v *Entry) { v.Work = fmt.Sprint("셋째 고침 ", i) })
		check(t, b.syncNow(context.Background()))
	}
	exchangeAll(t, b, a)
	if a.s.Entries[sample].Work != "셋째 고침 11" || len(a.journal.Sent) != 0 {
		t.Fatal(a.s.Entries, a.journal.Sent)
	}
	write(t, b, sample, func(v *Entry) { *v = Entry{} })
	exchangeAll(t, b, a)
	if len(a.s.Entries)+len(b.s.Entries) != 0 {
		t.Fatal(a.s.Entries, b.s.Entries)
	}

	// Turning it on without a connection does not start it later behind the user's back.
	check(t, a.pauseSync())
	c.Transport = lossy{calm, func() bool { return true }}
	if _, e = a.syncAPI(context.Background(), Request{Op: "on"}); e == nil || a.journal.On {
		t.Fatal("on without a server", e)
	}
	c.Transport = calm
}

// Three devices write, delete and sync at the same time, and some answers get lost. In the end all have
// the same journal, and nothing is missing that nobody deleted.
func TestHubSyncNeverLosesText(t *testing.T) {
	seed := time.Now().UnixNano()
	r := rand.New(rand.NewSource(seed))
	_, list := devices(t, 3)
	for _, d := range list {
		turnOn(t, d, "correct horse")
	}
	ep := list[0].hub()
	c, e := hubClient(hubName, "127.0.0.1:"+hubPort, ep.Cert, nil)
	check(t, e)
	calm := c.Transport
	c.Transport = lossy{calm, func() bool {
		time.Sleep(time.Duration(rand.Intn(8)) * time.Millisecond)
		return rand.Intn(6) == 0
	}}
	defer func() { c.Transport = calm }()
	var running sync.WaitGroup

	days := []string{"2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"}
	written, deleted := map[string]bool{}, map[string]bool{}
	for i := range 250 {
		d := list[r.Intn(3)]
		day := days[r.Intn(4)]
		word := fmt.Sprintf("<%d>", i)
		switch n := r.Intn(60); {
		case n < 20:
			written[word] = true
			write(t, d, day, func(v *Entry) {
				if r.Intn(2) == 0 {
					v.Work = strings.TrimLeft(v.Work+"\n"+word, "\n")
				} else {
					v.Work = word + v.Work
				}
			})
		case n < 30:
			written[word] = true
			write(t, d, day, func(v *Entry) { v.Tasks = append(v.Tasks, Task{Text: word}) })
		case n == 30:
			d.Lock()
			v := d.s.Entries[day]
			for w := range written {
				if strings.Contains(v.Work, w) || slices.ContainsFunc(v.Tasks, func(x Task) bool { return x.Text == w }) {
					deleted[w] = true
				}
			}
			check(t, d.entry(day, Entry{}, ""))
			d.Unlock()
		default:
			running.Add(1)
			go func() {
				defer running.Done()
				_ = d.syncNow(context.Background())
			}()
			time.Sleep(time.Duration(r.Intn(20)) * time.Millisecond)
		}
	}
	running.Wait()
	for _, d := range list {
		waitFiles(d)
	}
	c.Transport = calm
	exchangeAll(t, list...)
	for i, d := range list {
		if !sameState(d.s, list[0].s) {
			t.Fatalf("seed %d: device %d differs", seed, i)
		}
		for _, day := range days {
			if !sameEntry(d.s.Entries[day], d.journal.Entries[day]) {
				t.Fatalf("seed %d: device %d has unsent changes", seed, i)
			}
		}
	}
	all := ""
	for _, v := range list[0].s.Entries {
		all += v.Work
		for _, x := range v.Tasks {
			all += x.Text
		}
	}
	for _, w := range slices.Sorted(maps.Keys(written)) {
		if !deleted[w] && !strings.Contains(all, w) {
			t.Errorf("seed %d: %s is lost", seed, w)
		}
	}
	t.Log(len(written), "written,", len(deleted), "deleted,", len(all), "bytes")
}
