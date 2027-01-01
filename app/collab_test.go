package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func check(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func call(t *testing.T, d *Store, v Request) Obj {
	t.Helper()
	out, e := d.roomAPI(context.Background(), v)
	check(t, e)
	return out
}
func denied(t *testing.T, d *Store, v Request) {
	t.Helper()
	if _, err := d.roomAPI(context.Background(), v); err == nil {
		t.Fatalf("unexpected access %s", v.Op)
	}
}
func TestHubOnLoopback(t *testing.T) {
	h := fixture(t)
	_, e := h.hostConfig(Request{Op: "start", Host: "127.0.0.1", Nick: "Owner"})
	check(t, e)
	defer func() { h.hostConfig(Request{Op: "stop"}) }()
	if !h.maintain() {
		t.Fatal("stopped")
	}
	get := Request{Op: "get"}
	owner := call(t, h, get)["me"].(string)
	invite := Request{Op: "invite"}
	code := call(t, h, invite)["code"].(string)
	friend := fixture(t)
	join := Request{Op: "join", Nick: "Friend", Token: code}
	uid := call(t, friend, join)["me"].(string)
	other := fixture(t)
	denied(t, other, join)
	if _, e := decodeEndpoint("made up"); e == nil {
		t.Fatal("bad invitation accepted")
	}
	join.Token = call(t, h, invite)["code"].(string)
	join.Nick = "Stranger"
	call(t, other, join)
	call(t, h, Request{Op: "days", Days: []string{sample}})
	call(t, h, Request{Op: "friend", Peer: uid})
	hidden := func(db *Store) bool {
		return call(t, db, get)["people"].(map[string]any)[owner].(map[string]any)["days"] == nil
	}
	if !hidden(friend) {
		t.Fatal("activity disclosed before acceptance")
	}
	call(t, friend, Request{Op: "friend", Peer: owner})
	if hidden(friend) || !hidden(other) {
		t.Fatal("activity access")
	}
	space := call(t, h, Request{Op: "create", Title: "Study", Mode: "study", Peer: uid})["opened"].(string)
	if len(call(t, other, get)["rooms"].(map[string]any)) != 0 {
		t.Fatal("room disclosed")
	}
	denied(t, other, Request{Op: "publish", Room: space, Text: "test", Date: sample})
	denied(t, friend, Request{Op: "kick", Room: space, Peer: owner})
	if e := h.entry(sample, Entry{Work: "my-secret"}, ""); e != nil {
		t.Fatal(e)
	}
	check(t, h.attach(sample, "paper", "test.pdf", strings.NewReader("shared!"), 50))
	check(t, h.attach(sample, "note", "secret.pdf", strings.NewReader("secret"), 50))
	doc := h.s.Entries[sample].Files[0]
	publish := Request{Op: "publish", Room: space, Date: sample, Text: "Team progress", Files: []string{doc.ID}, Lectures: []Lecture{{"Linear algebra", "https://example.org/lecture", "14:37"}}}
	call(t, h, publish)
	call(t, friend, Request{Op: "publish", Room: space, Date: sample, Text: "Study update"})
	got := call(t, friend, get)
	raw, _ := json.Marshal(got)
	if bytes.Contains(raw, []byte("secret")) || bytes.Contains(raw, []byte(h.sharing.Client.Token)) {
		t.Fatal("private fields present")
	}
	var data struct{ Rooms map[string]Room }
	check(t, json.Unmarshal(raw, &data))
	rows := data.Rooms[space].Posts
	if len(rows) != 2 || rows[0].Author != owner || rows[1].Author != uid {
		t.Fatal(rows)
	}
	f := rows[0].Files[0]
	req := Request{Op: "download", Room: space, Post: rows[0].ID, Peer: f.ID, Shared: f, Date: sample, Rev: friend.s.Rev}
	denied(t, other, req)
	call(t, friend, req)
	contents, e := os.ReadFile(friend.file(sample, f))
	check(t, e)
	if string(contents) != "shared!" {
		t.Fatal("changed content")
	}
	denied(t, friend, Request{Op: "remove", Room: space, Post: rows[0].ID})
	edit := Request{Op: "publish", Room: space, Post: rows[0].ID, Text: "edited", Date: sample, Revision: rows[0].Created}
	call(t, h, edit)
	denied(t, h, edit)
	copyDevice := fixture(t)
	res := call(t, copyDevice, Request{Op: "join", Token: call(t, h, Request{Op: "pair"})["code"].(string)})
	if res["me"] != owner {
		t.Fatal("pairing")
	}
	_, e = h.hostConfig(Request{Op: "stop"})
	check(t, e)
	denied(t, friend, get)
	h, e = openStore(h.root)
	check(t, e)
	_, e = h.hostConfig(Request{Op: "start"})
	check(t, e)
	call(t, friend, get)
	call(t, h, Request{Op: "kick", Room: space, Peer: uid})
	req.Rev = friend.s.Rev
	denied(t, friend, req)
	call(t, h, Request{Op: "unfriend", Peer: uid})
	if !hidden(friend) {
		t.Fatal("activity access retained")
	}
	call(t, h, Request{Op: "revoke", Peer: uid})
	denied(t, friend, get)
	call(t, h, Request{Op: "remove", Room: space, Post: rows[0].ID})
	if _, e := os.Stat(h.path("hub", "objects", f.SHA)); !os.IsNotExist(e) {
		t.Fatal("expected deletion after last use")
	}
}
func TestV1UpgradeAndBackup(t *testing.T) {
	root := t.TempDir()
	s := State{Version: 1, Rev: id(), Projects: []Project{}, Entries: map[string]Entry{}}
	var old bytes.Buffer
	z := zip.NewWriter(&old)
	dates := []string{sample, "2026-12-30"}
	data := "paper contents"
	for _, d := range dates {
		f := File{id(), "연구 #1.pdf", "paper", int64(len(data)), digest(data)}
		s.Entries[d] = Entry{Files: []File{f}}
		check(t, atom(filepath.Join(root, "files", d, f.ID, f.Name), []byte(data)))
		w, e := z.Create(zipPath(d, f))
		check(t, e)
		io.WriteString(w, data)
	}
	check(t, saveConfig(filepath.Join(root, "journal.json"), s))
	w, _ := z.Create("journal.json")
	json.NewEncoder(w).Encode(s)
	z.Close()
	db, e := openStore(root)
	check(t, e)
	count := func(n int) {
		t.Helper()
		a, _ := os.ReadDir(db.path("objects"))
		if len(a) != n {
			t.Fatal("object count", len(a), n)
		}
	}
	count(1)
	if db.s.Version != 2 {
		t.Fatal("migration")
	}
	check(t, db.attach(sample, "paper", "renamed.pdf", strings.NewReader(data), 100))
	if len(db.s.Entries[sample].Files) != 1 {
		t.Fatal("duplicate")
	}
	check(t, db.attach(sample, "paper", "연구 #1.pdf", strings.NewReader(data+" revised"), 100))
	count(2)
	check(t, db.entry(sample, Entry{}, ""))
	count(1)
	_, _, e = db.restore(bytes.NewReader(old.Bytes()))
	check(t, e)
	count(1)
	check(t, db.reuse(Request{Where: sample, Date: "2026-12-31", ID: db.s.Entries[sample].Files[0].ID}))
	count(1)
	check(t, db.entry("2026-12-21", Entry{Lectures: []Lecture{{"강의", "https://example.org/c", "33:10"}}}, ""))
	if e := db.entry("2026-12-22", Entry{Lectures: []Lecture{{"강의", "javascript:alert(1)", ""}}}, ""); e == nil {
		t.Fatal("bad link")
	}
	var b bytes.Buffer
	_, e = db.writeArchive(&b)
	check(t, e)
	zr, e := zip.NewReader(bytes.NewReader(b.Bytes()), int64(b.Len()))
	check(t, e)
	docs := 0
	for _, x := range zr.File {
		if strings.HasPrefix(x.Name, "materials/") {
			docs++
		}
	}
	if docs != 1 {
		t.Fatal(docs)
	}
	_, _, e = db.restore(bytes.NewReader(b.Bytes()))
	check(t, e)
	count(1)
	for d := range db.s.Entries {
		check(t, db.entry(d, Entry{}, ""))
	}
	count(0)
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestSlackPipeline(t *testing.T) {
	old := slackClient
	defer func() { slackClient = old }()
	db := fixture(t)
	_, e := db.configureSlack(Request{Token: "test-only", Auto: true, Channel: "C1234567", Thursday: true})
	check(t, e)
	date := "2026-12-31"
	check(t, db.attach(date, "note", "랩미팅.pptx", strings.NewReader("testdeck"), 50))
	file := db.s.Entries[date].Files[0]
	send := Request{Date: date, ID: file.ID, Channel: "C1234567", Auto: true, Mode: "deck"}
	for _, v := range []Request{{Date: date, Channel: send.Channel, Auto: true}, {Date: sample, Channel: send.Channel, Mode: "deck", Auto: true}, {Date: date, Channel: "C1111111", Mode: "deck", Auto: true}} {
		if db.slack.eligible(v, file) {
			t.Fatal("unexpected auto-send")
		}
	}
	i := 0
	slackClient = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		i++
		data := `{"ok":true}`
		if i != 2 && r.Header.Get("Authorization") != "Bearer test-only" {
			t.Fatal("missing auth")
		}
		switch i {
		case 1:
			check(t, r.ParseForm())
			if r.Form.Get("length") != "8" || r.Form.Get("filename") != file.Name || !strings.HasSuffix(r.URL.Path, "getUploadURLExternal") {
				t.Fatal(r.Form)
			}
			data = `{"ok":true,"file_id":"F1234","upload_url":"https://files.slack.com/upload/mock"}`
		case 2:
			b, _ := io.ReadAll(r.Body)
			if string(b) != "testdeck" || r.Header.Get("Authorization") != "" {
				t.Fatal("unexpected content")
			}
			data = "ok"
		case 3:
			check(t, r.ParseForm())
			if r.Form.Get("channel_id") != send.Channel || !strings.Contains(r.Form.Get("files"), "F1234") || !strings.HasSuffix(r.URL.Path, "completeUploadExternal") {
				t.Fatal(r.Form)
			}
		default:
			t.Fatal("duplicate upload")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(data)), Header: http.Header{}}, nil
	})}
	_, e = db.sendSlack(context.Background(), send)
	check(t, e)
	out, e := db.sendSlack(context.Background(), send)
	check(t, e)
	if i != 3 || out["duplicate"] != true {
		t.Fatal("delivery receipt")
	}
	b, _ := os.ReadFile(db.path("slack.json"))
	if bytes.Contains(b, []byte("test-only")) {
		t.Fatal("token persisted")
	}
}
