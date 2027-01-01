package main

import (
	"context"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDrivePaperOneRound(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	withPaper(t, a)
	g.signIn(t, a)
	g.signIn(t, b)
	box := Part{ID: "note-" + talkPaper + "-0123456789ab-box2", Title: "상자", Text: "> A garden observation\n> [a.pdf 1쪽](#pdf-" + talkPaper + "-1)\n\n공유할 메모"}
	write(t, a, sample, func(v *Entry) { v.Parts = []Part{box} })
	say(t, a, "garden", false, 100, "질문", "답변")
	translateHere(t, a, 1, "옮긴 글")
	// The button should only return after publications and incoming conversations, even on the first request.
	now := func(d *Store) Obj {
		t.Helper()
		res, e := d.syncAPI(context.Background(), Request{Op: "now"})
		check(t, e)
		return res["sync"].(Obj)
	}
	now(a)
	waitFiles(a)
	next := b.journal.Chain.Next
	missed := false
	g.Lock()
	g.fail = func(r *http.Request) (int, string) {
		if !missed && strings.HasSuffix(r.URL.Path, "/"+next) {
			missed = true
			return 404, "notFound"
		}
		return 0, ""
	}
	g.Unlock()
	info := now(b)
	got := info["talked"].(map[string]int)[talkPaper]
	waitFiles(b)
	if !missed || !slices.Equal(b.s.Entries[sample].Parts, []Part{box}) {
		t.Error("Drive listed an annotation change missed during the first read", missed, b.s.Entries[sample].Parts)
	}
	if got == 0 {
		t.Error("manual sync returned before receiving the paper history")
	}
	says(t, "garden: 질문 답변\nmap[1:옮긴 글] map[]", b)
}

func TestDriveRecoverMissingChat(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	withPaper(t, a)
	say(t, a, "garden", false, 100, "question", "answer")
	say(t, a, "field", false, 200, "more", "text")
	say(t, a, "pin", true, 300, "ask", "answer")
	g.signIn(t, a)
	g.signIn(t, b)
	syncOnce(t, b)
	check(t, os.Remove(b.chatFile(talkKey(talkPaper, "garden", false))))
	check(t, os.Remove(b.chatFile(talkKey(talkPaper, "pin", true))))
	say(t, b, "new", false, 400, "extra", "answer")
	syncOnce(t, b)
	c := computer(t)
	g.signIn(t, c)
	syncOnce(t, c)
	says(t, "field: more text\ngarden: question answer\nnew: extra answer\npin?: ask answer\nmap[] map[]", b, c)
	check(t, b.dropTalk(talkPaper, "garden"))
	syncOnce(t, b)
	syncOnce(t, c)
	says(t, "field: more text\nnew: extra answer\npin?: ask answer\nmap[] map[]", b, c)
}

func TestDriveRetryPaperRead(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	withPaper(t, a)
	g.signIn(t, a)
	g.signIn(t, b)
	say(t, a, "garden", false, 100, "question", "answer")
	syncOnce(t, a)
	names := g.named("paper " + a.journal.Vault + " ")
	if len(names) != 1 {
		t.Fatal("paper upload missing")
	}
	g.Lock()
	g.fail = func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/"+names[0].ID) {
			return 403, "rateLimitedForTest"
		}
		return 0, ""
	}
	g.Unlock()
	info, e := b.syncAPI(context.Background(), Request{Op: "now"})
	check(t, e)
	waitFiles(b)
	if info["sync"].(Obj)["error"] == "" || b.sync.timer == nil {
		t.Error("missing paper read failure or retry", b.syncInfo())
	}
	g.Lock()
	g.fail = nil
	g.Unlock()
	syncOnce(t, b)
	says(t, "garden: question answer\nmap[] map[]", b)
	if b.syncInfo()["error"] != "" {
		t.Fatal(b.syncInfo())
	}
	b.Lock()
	b.syncSoon(syncRetry)
	later := b.sync.due
	b.syncSoon(syncDelay)
	if !b.sync.due.Before(later) {
		t.Error("an edit was left behind a delayed retry")
	}
	sooner := b.sync.due
	b.syncSoon(30 * time.Second)
	if b.sync.due != sooner {
		t.Error("a foreground check postponed the pending edit")
	}
	b.Unlock()
}
