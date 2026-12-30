package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestThreads(t *testing.T) {
	h := fixture(t)
	_, e := h.hostConfig(Request{Op: "start", Host: "127.0.0.1", Nick: "Owner"})
	check(t, e)
	defer func() { h.hostConfig(Request{Op: "stop"}) }()
	join := func(nick string) (*Store, string) {
		s := fixture(t)
		code := call(t, h, Request{Op: "invite"})["code"].(string)
		return s, call(t, s, Request{Op: "join", Nick: nick, Token: code})["me"].(string)
	}
	friend, uid := join("Friend")
	other, _ := join("Stranger")
	if call(t, h, Request{Op: "get"})["threads"] != true {
		t.Fatal("threads not announced")
	}
	call(t, h, Request{Op: "friend", Peer: uid})
	owner := call(t, h, Request{Op: "get"})["me"].(string)
	call(t, friend, Request{Op: "friend", Peer: owner})
	room := call(t, h, Request{Op: "create", Title: "Study", Mode: "study", Peer: uid})["opened"].(string)
	data := func() HubData {
		var d HubData
		check(t, readConfig(filepath.Join(h.root, "hub", "hub.json"), &d))
		return d
	}
	posts := func() []SharedPost { return data().Rooms[room].Posts }
	call(t, h, Request{Op: "publish", Room: room, Date: sample, Text: "root"})
	root := posts()[0]
	reply := Request{Op: "publish", Room: room, Date: "2001-01-01", Parent: root.ID, Text: "reply"}
	denied(t, other, reply)
	// A reply with a file from this computer, which is not in the journal.
	check(t, h.attach(sample, "note", "a.txt", strings.NewReader("in the reply"), 50))
	reply.Date, reply.Files = sample, []string{h.s.Entries[sample].Files[0].ID}
	call(t, friend, Request{Op: "publish", Room: room, Date: "2001-01-01", Parent: root.ID, Text: "reply"})
	call(t, h, reply)
	all := posts()
	if len(all) != 3 || all[1].Parent != root.ID || all[1].Date != sample {
		t.Fatalf("reply %+v", all)
	}
	object := filepath.Join(h.root, "hub", "objects", all[2].Files[0].SHA)
	_, e = os.Stat(object)
	check(t, e)
	denied(t, h, Request{Op: "publish", Room: room, Date: sample, Parent: all[1].ID, Text: "nested"})
	denied(t, h, Request{Op: "publish", Room: room, Date: sample, Parent: "missing", Text: "lost"})
	// An edit keeps the thread, also from an app that sends no parent.
	edit := Request{Op: "publish", Room: room, Post: all[1].ID, Date: "2001-01-01", Text: "edited", Revision: all[1].Created}
	denied(t, h, edit)
	call(t, friend, edit)
	if v := posts()[1]; v.Text != "edited" || v.Parent != root.ID || v.Date != sample {
		t.Fatalf("edit %+v", v)
	}
	// Replies follow the date of their post.
	call(t, h, Request{Op: "publish", Room: room, Post: root.ID, Date: "2001-02-03", Text: "moved", Revision: root.Created})
	if posts()[2].Date != "2001-02-03" {
		t.Fatal("reply left behind")
	}
	denied(t, friend, Request{Op: "remove", Room: room, Post: all[2].ID})
	denied(t, other, Request{Op: "remove", Room: room, Post: all[1].ID})
	call(t, h, Request{Op: "remove", Room: room, Post: all[1].ID}) // the owner of the space
	if len(posts()) != 2 {
		t.Fatal("reply kept")
	}
	call(t, friend, Request{Op: "publish", Room: room, Date: sample, Parent: root.ID, Text: "again"})
	denied(t, h, Request{Op: "remove", Room: room, Post: root.ID, Replies: 1}) // the second reply was not shown yet
	call(t, h, Request{Op: "remove", Room: room, Post: root.ID, Replies: 2})
	if len(posts()) != 0 {
		t.Fatal("replies kept", posts())
	}
	if _, e = os.Stat(object); !os.IsNotExist(e) {
		t.Fatal("file of a removed reply kept", e)
	}
}
