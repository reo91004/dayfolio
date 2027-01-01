package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func talked(at int64, words ...string) (out []message) {
	for i, w := range words {
		out = append(out, message{Role: []string{"you", "ai"}[i%2], Text: w, At: at + int64(i/2)})
	}
	return out
}

// In whatever order and however often versions meet, the same comes out, and nothing that was said is lost.
func TestTalksJoin(t *testing.T) {
	r := rand.New(rand.NewSource(3))
	for range 500 {
		all := []talks{}
		for i := range 4 {
			c := chat{Tool: []string{"claude", "codex"}[r.Intn(2)], Saved: int64(r.Intn(4)), Temp: r.Intn(2) == 0}
			for at := range int64(6) {
				if r.Intn(3) == 0 {
					c.Messages = append(c.Messages, talked(at+1, "q", "a")...)
				}
			}
			if r.Intn(9) == 0 {
				c = chat{Gone: true}
			}
			v := talks{Pages: map[string]said{fmt.Sprint(r.Intn(3)): {fmt.Sprint(i), int64(1 + r.Intn(3))}}, Reset: int64(r.Intn(3))}
			if r.Intn(4) > 0 {
				v.Chats = map[string]chat{"one": c}
			}
			all = append(all, v)
		}
		want := all[0].join(all[1]).join(all[2]).join(all[3])
		got := talks{}.join(all[r.Intn(4)])
		for _, i := range append(r.Perm(4), r.Perm(4)...) {
			got = all[i].join(got)
		}
		if !alike(got, want) || !alike(want, want.join(all[0])) {
			t.Fatalf("%+v\n%+v\n%+v", all, want, got)
		}
		back, e := unpackTalks(want.pack())
		if check(t, e); !alike(back.join(talks{}), want) {
			t.Fatal(back)
		}
	}
}

var talkPaper = digest("a paper")[:12]

func say(t *testing.T, d *Store, id string, temp bool, at int64, words ...string) {
	t.Helper()
	key := talkKey(talkPaper, id, temp)
	c, e := d.loadChat(key)
	check(t, e)
	c.Tool, c.Session = "claude", "of-"+filepath.Base(d.root)
	c.Messages = append(c.Messages, talked(at, words...)...)
	check(t, d.saveTalk(key, c))
}
func translateHere(t *testing.T, d *Store, page int, text string) {
	t.Helper()
	d.talks.Lock()
	defer d.talks.Unlock()
	check(t, keepTranslation(d.path("assistant", "papers", talkPaper), translationFile, page, text))
}
func keepHere(t *testing.T, d *Store, id string) {
	t.Helper()
	check(t, os.Rename(d.chatFile(talkKey(talkPaper, id, true)), d.chatFile(talkKey(talkPaper, id, false))))
}

// spoken is all that a computer shows of the paper.
func spoken(d *Store) string {
	dir, out := d.path("assistant", "papers", talkPaper), []string{}
	for _, c := range chatsOf(dir) {
		line := fmt.Sprint(c.ID, map[bool]string{true: "?"}[c.Temp], ":", c.Broken)
		for _, m := range c.Messages {
			line += " " + m.Text
		}
		out = append(out, line)
	}
	slices.Sort(out)
	return strings.Join(out, "\n") + "\n" + fmt.Sprint(translated[int](dir, translationFile), translated[string](dir, passageFile))
}
func says(t *testing.T, want string, list ...*Store) {
	t.Helper()
	for i, d := range list {
		if got := spoken(d); got != want {
			t.Fatalf("computer %d has\n%s\nand not\n%s\n%v", i, got, want, d.syncInfo()["error"])
		}
	}
}
func withPaper(t *testing.T, d *Store) {
	t.Helper()
	d.Lock()
	defer d.Unlock()
	check(t, d.attach(sample, "paper", "a.pdf", strings.NewReader("a paper"), 7))
}

// talkRounds exchanges twice and waits for what follows the text, however busy the computer is.
func talkRounds(t *testing.T, list ...*Store) {
	t.Helper()
	for range 2 {
		for _, d := range list {
			check(t, d.syncNow(context.Background()))
			d.syncFiles()
			waitFiles(d)
		}
	}
}

// talkFiles counts the files about papers at the place, which a computer has just looked at.
func talkFiles(d *Store) int {
	d.Lock()
	defer d.Unlock()
	return len(d.sync.talks)
}

// journeys is what happens to conversations between two computers, at whatever place they meet.
func journeys(t *testing.T, a, b *Store, both func()) {
	t.Helper()
	withPaper(t, a)
	say(t, a, "one", false, 100, "q1", "a1")
	say(t, a, "two", true, 100, "t1", "u1")
	translateHere(t, a, 1, "하나")
	both()
	says(t, "one: q1 a1\ntwo?: t1 u1\nmap[1:하나] map[]", a, b)
	if c, _ := b.loadChat(talkKey(talkPaper, "one", false)); c.Session != "" {
		t.Fatal("a session went along")
	}

	// Nothing new makes no new file, and what is replaced goes.
	files := talkFiles(b)
	both()
	if n := talkFiles(b); files != 1 || n != 1 {
		t.Fatal(files, n)
	}

	// Both go on at the same time.
	say(t, a, "one", false, 200, "q2", "a2")
	say(t, b, "one", false, 300, "q3", "a3")
	translateHere(t, b, 2, "둘")
	both()
	says(t, "one: q1 a1 q2 a2 q3 a3\ntwo?: t1 u1\nmap[1:하나 2:둘] map[]", a, b)
	if c, _ := a.loadChat(talkKey(talkPaper, "one", false)); c.Session != "" {
		t.Fatal("the session does not know what was said elsewhere")
	}

	// One is deleted here, although it goes on there, and the other moved to the conversations there.
	check(t, a.dropTalk(talkPaper, "one"))
	say(t, b, "one", false, 400, "q4", "a4")
	keepHere(t, b, "two")
	both()
	says(t, "two: t1 u1\nmap[1:하나 2:둘] map[]", a, b)
	if e := b.saveTalk(talkKey(talkPaper, "one", false), chat{Messages: talked(500, "q5")}); e != errTalkGone {
		t.Fatal(e)
	}

	// The translation goes with the paper and does not come back with it. A new one does.
	write(t, b, sample, func(v *Entry) { v.Files, v.Work = nil, "without the paper" })
	both()
	says(t, "two: t1 u1\nmap[] map[]", a, b)
	withPaper(t, a)
	both()
	says(t, "two: t1 u1\nmap[] map[]", a, b)
	translateHere(t, a, 3, "셋")
	both()
	says(t, "two: t1 u1\nmap[3:셋] map[]", a, b)

	// Nor does one that was still on its way when the paper went and came back.
	translateHere(t, b, 4, "넷")
	time.Sleep(2 * time.Millisecond)
	write(t, a, sample, func(v *Entry) { v.Files = nil })
	withPaper(t, a)
	translateHere(t, a, 3, "셋")
	both()
	says(t, "two: t1 u1\nmap[3:셋] map[]", a, b)

	// What is lost or damaged on one computer comes back, and is no wish to delete anything.
	check(t, os.RemoveAll(a.path("assistant")))
	both()
	says(t, "two: t1 u1\nmap[3:셋] map[]", a, b)
	put(t, a.chatFile(talkKey(talkPaper, "two", false)), "{")
	both()
	says(t, "two: t1 u1\nmap[3:셋] map[]", a, b)
}

func TestTalksOverTheServer(t *testing.T) {
	_, list := devices(t, 3)
	a, b := list[0], list[1]
	withPaper(t, a)
	say(t, a, "early", false, 50, "q0", "a0") // before synchronisation was on
	turnOn(t, a, "")
	turnOn(t, b, "correct horse")
	talkRounds(t, a, b)
	says(t, "early: q0 a0\nmap[] map[]", a, b)
	check(t, a.dropTalk(talkPaper, "early"))
	journeys(t, a, b, func() { t.Helper(); talkRounds(t, a, b); same(t, a, b) })
	have := spoken(a)
	// The looks of outlines go the same way, and the last ones count.
	check(t, a.keepLooks(`{"font":"serif"}`))
	talkRounds(t, a, b)
	check(t, b.keepLooks(`{"font":"mono"}`))
	turnOn(t, list[2], "correct horse")
	talkRounds(t, list[2], b, a)
	says(t, have, list[2])
	for _, d := range list {
		if x := d.syncInfo()["looks"]; x != `{"font":"mono"}` {
			t.Fatal(x)
		}
	}
	if a.keepLooks("{") == nil {
		t.Fatal("kept what is no JSON")
	}

	// What 1.24 gets to know of the server is what it can use. It deletes everything else there.
	var page journalPage
	_, e := a.hub().ask(context.Background(), HubRequest{Op: "journal"}, nil, 0, &page)
	check(t, e)
	// And they take nothing of the room that the text of the journal has.
	if len(page.Talks) != 2 || len(page.Files) != 1 || len(page.Items) != 2 {
		t.Fatal(page.Files, page.Talks, len(page.Items))
	}
}

func TestTalksOverDrive(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	g.signIn(t, a)
	g.signIn(t, b)
	driveCompact = 3
	journeys(t, a, b, func() { t.Helper(); talkRounds(t, a, b); same(t, a, b) })
	have := spoken(a)
	c := computer(t)
	g.signIn(t, c)
	talkRounds(t, c)
	says(t, have, c)
	// 1.24 deletes the files that begin with the ID of the copy and that no day uses.
	if n := len(g.named("paper " + a.journal.Vault + " ")); n != 1 || len(g.named(a.journal.Vault+" ")) != 1 {
		t.Fatal(n)
	}

	// An upload that fails is made again.
	say(t, a, "three", false, 900, "q", "a")
	g.fail = func(r *http.Request) (int, string) {
		if r.URL.Query().Get("uploadType") == "resumable" {
			return 403, `{"error":{"errors":[{"reason":"storageQuotaExceeded"}]}}`
		}
		return 0, ""
	}
	syncOnce(t, a)
	if a.syncInfo()["error"] == "" || !a.sync.talksDue || a.sync.timer == nil {
		t.Fatal(a.syncInfo())
	}
	g.fail = nil
	talkRounds(t, a, b)
	if a.syncInfo()["error"] != "" || !strings.Contains(spoken(b), "three: q a") {
		t.Fatal(a.syncInfo(), spoken(b))
	}
}

func TestTalksOverCloud(t *testing.T) {
	fakeCloud(t)
	r := rand.New(rand.NewSource(1))
	a, b := newMac(t), newMac(t)
	a.on(t)
	deliver(t, r, a, b, 1, 0)
	b.on(t)
	both := func() { t.Helper(); settle(t, a, b); same(t, a.Store, b.Store) }
	journeys(t, a.Store, b.Store, both)

	// A file that is still on its way is neither replaced nor counted as read.
	have := spoken(a.Store)
	say(t, a.Store, "late", false, 900, "q", "a")
	a.sync(t)
	deliver(t, r, a, b, 1, 1) // only halves
	say(t, b.Store, "here", false, 901, "q", "a")
	b.sync(t)
	both()
	if got := spoken(b.Store); !strings.Contains(got, "late: q a") || !strings.Contains(got, "here: q a") {
		t.Fatal(have, got)
	}

	// Data that was put back to an earlier state does not take away what came later.
	old := filepath.Join(t.TempDir(), "old")
	check(t, os.CopyFS(old, os.DirFS(a.path("assistant"))))
	say(t, a.Store, "late", false, 950, "q2", "a2")
	both()
	check(t, os.RemoveAll(a.path("assistant")))
	check(t, os.CopyFS(a.path("assistant"), os.DirFS(old)))
	say(t, a.Store, "late", false, 960, "q3", "a3")
	both()
	if !strings.Contains(spoken(a.Store), "late: q a q2 a2 q3 a3") {
		t.Fatal(spoken(a.Store))
	}
	says(t, spoken(a.Store), b.Store)
}

// A question by its passage goes after a week on every computer, unless one of them has kept it.
func TestTalksEndOfAWeek(t *testing.T) {
	_, list := devices(t, 2)
	a, b := list[0], list[1]
	turnOn(t, a, "")
	turnOn(t, b, "correct horse")
	withPaper(t, a)
	say(t, a, "one", true, 100, "q1", "a1")
	say(t, a, "two", true, 100, "q2", "a2")
	// Age the original before it is sent so all copies have the same timestamp.
	for _, c := range chatsOf(a.path("assistant", "papers", talkPaper)) {
		c.Saved -= (24 * time.Hour).Milliseconds()
		check(t, a.saveChat(talkKey(talkPaper, c.ID, c.Temp), c.chat))
	}
	talkRounds(t, a, b)
	says(t, "one?: q1 a1\ntwo?: q2 a2\nmap[] map[]", a, b)
	keepHere(t, b, "two")
	was := tempLifetime
	defer func() { tempLifetime = was }()
	tempLifetime = time.Hour
	(&App{Store: a}).dropOldTemps()
	says(t, "\nmap[] map[]", a)
	talkRounds(t, a, b)
	(&App{Store: b}).dropOldTemps()
	says(t, "two: q2 a2\nmap[] map[]", a, b)
}

// While an answer is on its way, an exchange brings more to its conversation or moves it.
func TestAnswerDuringAnExchange(t *testing.T) {
	d := fixture(t)
	say(t, d, "one", false, 100, "q1", "a1")
	say(t, d, "two", true, 100, "t1")
	dir := d.path("assistant", "papers", talkPaper)
	take := func(v talks) {
		t.Helper()
		d.talks.Lock()
		defer d.talks.Unlock()
		mine, _ := talksOf(dir)
		check(t, d.takeTalks(talkPaper, mine, mine.join(v)))
	}
	one, two := talkKey(talkPaper, "one", false), talkKey(talkPaper, "two", true)
	mine, e := d.loadChat(one)
	check(t, e)
	mine.Session, mine.Messages = "new", append(mine.Messages, talked(200, "q2", "a2")...)
	asked, e := d.loadChat(two)
	check(t, e)
	asked.Messages = append(asked.Messages, message{Role: "ai", Text: "u1", At: 100})
	take(talks{Chats: map[string]chat{"one": {Messages: talked(150, "q3", "a3")}, "two": {Messages: talked(100, "t1"), Saved: 1}}})
	check(t, d.saveTalk(one, mine))
	check(t, d.saveTalk(two, asked))
	says(t, "one: q1 a1 q3 a3 q2 a2\ntwo: t1 u1\nmap[] map[]", d)
	if c, _ := d.loadChat(one); c.Session != "" {
		t.Fatal(c.Session)
	}
}

// What 1.24 stored has neither times of messages nor of translations.
func TestTalksOfOlderVersions(t *testing.T) {
	d := fixture(t)
	put(t, d.chatFile(talkKey(talkPaper, "one", false)), `{"tool":"claude","session":"s","messages":[{"role":"you","text":"a"},{"role":"ai","text":"b"},{"role":"you","text":"a"}]}`)
	put(t, d.path("assistant", "papers", talkPaper, translationFile), `{"1":"하나"}`)
	v, whole := talksOf(d.path("assistant", "papers", talkPaper))
	if b, _ := json.Marshal(v.join(v)); !whole || len(v.Chats["one"].Messages) != 3 || v.Chats["one"].Saved == 0 || v.Pages["1"].Text != "하나" || string(b) == "" || !alike(v.join(v), v) {
		t.Fatal(v)
	}
	translateHere(t, d, 2, "둘")
	d.dropTranslations(talkPaper)
	translateHere(t, d, 1, "새로")
	says(t, "one: a b a\nmap[1:새로] map[]", d)
}
