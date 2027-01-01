package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func fixture(t *testing.T) *Store {
	t.Helper()
	db, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return db
}

const sample = "2026-12-29"

func TestBackupAndRestore(t *testing.T) {
	db := fixture(t)
	if err := db.entry(sample, Entry{Work: "오늘의 기록", Projects: []string{"study"}}, ""); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"첫 파일", "둘째 파일"} {
		if e := db.attach(sample, "note", "동일 이름.md", strings.NewReader(text), 100); e != nil {
			t.Fatal(e)
		}
	}
	snap, _, e := db.backup(t.TempDir(), "test")
	if e != nil {
		t.Fatal(e)
	}
	if e = db.entry(sample, Entry{Learn: "복원 전"}, ""); e != nil {
		t.Fatal(e)
	}
	f, e := os.Open(snap)
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	rollback, _, e := db.restore(f)
	if e != nil {
		t.Fatal(e)
	}
	restored, e := openStore(db.root)
	if e != nil {
		t.Fatal(e)
	}
	rec := restored.s.Entries[sample]
	if rec.Work != "오늘의 기록" || len(rec.Files) != 2 {
		t.Fatal("invalid record")
	}
	for i, s := range []string{"첫 파일", "둘째 파일"} {
		b, e := os.ReadFile(db.file(sample, rec.Files[i]))
		if e != nil || string(b) != s {
			t.Fatal(e, string(b))
		}
	}
	f2, e := os.Open(rollback)
	if e != nil {
		t.Fatal(e)
	}
	defer f2.Close()
	if _, _, e = db.restore(f2); e != nil || db.s.Entries[sample].Learn != "복원 전" {
		t.Fatal("rollback failed")
	}
}
func TestInvalidInputs(t *testing.T) {
	db := fixture(t)
	if e := db.attach(sample, "result", "sample.csv", strings.NewReader("file"), 2); e == nil {
		t.Fatal("file beyond limit")
	}
	if e := db.attach(sample, "result", "sample.csv", strings.NewReader("file"), 8); e != nil {
		t.Fatal(e)
	}
	rev := db.s.Rev
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	w, _ := z.Create("journal.json")
	json.NewEncoder(w).Encode(db.s)
	w, _ = z.Create(zipPath(sample, db.s.Entries[sample].Files[0]))
	io.WriteString(w, "xxxx")
	z.Close()
	if _, _, e := db.restore(&buf); e == nil || db.s.Rev != rev {
		t.Fatal("corrupt file accepted")
	}
	if e := db.entry("2026-02-30", Entry{Work: "a"}, ""); e == nil {
		t.Fatal("bad day accepted")
	}
	if e := db.entry(sample, Entry{Projects: []string{"bogus"}}, ""); e == nil {
		t.Fatal("bad tag accepted")
	}
	if e := db.entry(sample, Entry{Files: []File{{ID: "x", Name: "outside.txt"}}}, ""); e == nil {
		t.Fatal("unclaimed attachment accepted")
	}
	for _, n := range []string{"..", "CON.txt", "../../name", "doc:bad", "file\\test", "\u0000", "/abs/x"} {
		if safeName(n) == n || filepath.Dir(safeName(n)) != "." {
			t.Fatal(n)
		}
	}
}
func TestLocalBoundary(t *testing.T) {
	a := &App{Store: fixture(t), prefix: "/secret/", host: "127.0.0.1:4040"}
	for _, c := range []struct {
		host, orig, key, token string
		status                 int
	}{
		{a.host, "", "api/status", "1", 200}, {a.host, "", "api/status", "", 403}, {"other.test", "", "api/status", "1", 404}, {a.host, "https://external.example", "api/status", "1", 404}, {a.host, "", "api/save", "1", 400}} {
		req := httptest.NewRequest("POST", "http://"+c.host+a.prefix+c.key, strings.NewReader("{}"))
		req.Header.Set("Origin", c.orig)
		req.Header.Set("X-Dayfolio", c.token)
		w := httptest.NewRecorder()
		a.ServeHTTP(w, req)
		if w.Code != c.status {
			t.Errorf("%v: %d", c, w.Code)
		}
	}
}
func TestNotionProtocol(t *testing.T) {
	pid := "f78aa418aca74cd99dd70eb3a0b03d90"
	link := "https://www.notion.so/my-page-" + pid + "?pvs=4"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" || r.Header.Get("Notion-Version") != "2026-12-01" {
			t.Error("header mismatch")
		}
		switch r.Method {
		case "GET":
			if r.URL.Path != "/pages/"+pid+"/markdown" {
				t.Error("wrong path")
			}
			json.NewEncoder(w).Encode(Obj{"markdown": "검증", "truncated": false})
		case "POST":
			var p struct {
				Parent     map[string]string
				Markdown   string
				Properties Obj
			}
			json.NewDecoder(r.Body).Decode(&p)
			if p.Parent["page_id"] != pid || p.Markdown != "기록" || p.Properties["title"] == nil || r.URL.Path != "/pages" {
				t.Error("unexpected page payload")
			}
			json.NewEncoder(w).Encode(Obj{"url": "https://notion.so/new"})
		default:
			t.Error("unexpected method")
		}
	}))
	defer server.Close()
	old := notionRoot
	notionRoot = server.URL
	defer func() { notionRoot = old }()
	v, e := notion("fixture", link, "", "", false)
	if e != nil || v["text"] != "검증" {
		t.Fatal(e)
	}
	v, e = notion("fixture", link, "연구일지", "기록", true)
	if e != nil || v["url"] != "https://notion.so/new" {
		t.Fatal(e)
	}
}
func TestMCPAccess(t *testing.T) {
	db := fixture(t)
	if _, e := db.setPersonalLock(false); e != nil {
		t.Fatal(e)
	}
	if err := db.entry(sample, Entry{Work: "review"}, ""); err != nil {
		t.Fatal(err)
	}
	args := json.RawMessage(`{"date":"2026-12-29"}`)
	if _, e := callTool(db.root, false, nil, "read_journal", args); e == nil {
		t.Error("missing opt-in")
	}
	v, e := callTool(db.root, true, nil, "read_journal", args)
	if e != nil || !strings.Contains(v, "review") {
		t.Error(e)
	}
	if _, e = callTool(db.root, false, nil, "suggest_entry", json.RawMessage(`{"date":"2026-12-29","text":"Draft"}`)); e != nil {
		t.Fatal(e)
	}
	list := inbox(db.root, nil)
	if len(list) != 1 || db.s.Entries[sample].Work != "review" {
		t.Fatal("immediate write")
	}
	if e = db.entry(sample, Entry{Work: "review + Draft"}, list[0].ID); e != nil || len(inbox(db.root, nil)) != 0 {
		t.Fatal(e)
	}
}

func TestRestoreWithLostOriginal(t *testing.T) {
	db, e := openStore(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	if e = db.attach("2026-01-02", "note", "a.txt", strings.NewReader("body"), maxFile); e != nil {
		t.Fatal(e)
	}
	if e = db.attach("2026-01-03", "note", "b.txt", strings.NewReader("second"), maxFile); e != nil {
		t.Fatal(e)
	}
	good, _, e := db.backup(t.TempDir(), "good")
	if e != nil {
		t.Fatal(e)
	}
	f := db.s.Entries["2026-01-02"].Files[0]
	if e = os.Remove(db.file("", f)); e != nil {
		t.Fatal(e)
	}
	altered := db.s.Entries["2026-01-03"].Files[0]
	if e = os.WriteFile(db.file("", altered), []byte("broken"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, damaged, e := db.backup(t.TempDir(), "bad"); e != nil || len(damaged) != 2 {
		t.Fatal(damaged, e)
	}
	src, e := os.Open(good)
	if e != nil {
		t.Fatal(e)
	}
	defer src.Close()
	safety, damaged, e := db.restore(src)
	if e != nil || len(damaged) != 2 {
		t.Fatal(damaged, e)
	}
	if e = verifyObject(db.file("", f), db.s.Entries["2026-01-02"].Files[0]); e != nil {
		t.Fatal(e)
	}
	// The safety backup made from the damaged journal can itself be restored.
	z, e := zip.OpenReader(safety)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	if !slices.ContainsFunc(z.File, func(f *zip.File) bool { return strings.HasSuffix(f.Name, "-b.txt") }) {
		t.Fatal("the altered file was not kept")
	}
	undo, e := os.Open(safety)
	if e != nil {
		t.Fatal(e)
	}
	defer undo.Close()
	if _, _, e = db.restore(undo); e != nil || len(db.s.Entries) != 2 || len(db.s.Entries["2026-01-02"].Files) != 0 {
		t.Fatal(e)
	}
}
func TestOutlineOpeningPreference(t *testing.T) {
	root := t.TempDir()
	db, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if db.p.OutlineInline {
		t.Fatal("new window must be the default")
	}
	a := &App{Store: db}
	for _, inline := range []bool{true, false} {
		value := "false"
		if inline {
			value = "true"
		}
		for _, body := range []string{`{"prefs":{"outlineInline":` + value + `}}`, `{"prefs":{"server":"lab"}}`} {
			if _, err = a.execute("prefs", httptest.NewRequest("POST", "/", strings.NewReader(body))); err != nil {
				t.Fatal(err)
			}
		}
		again, err := openStore(root)
		if err != nil {
			t.Fatal(err)
		}
		if again.p.OutlineInline != inline || again.p.Server != "lab" {
			t.Fatal(again.p)
		}
	}
}

func TestSettingsMergeAcrossWindows(t *testing.T) {
	db, e := openStore(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	a := &App{Store: db}
	for _, body := range []string{`{"prefs":{"backup":"/new"}}`, `{"prefs":{"server":"lab"}}`, `{"prefs":{"ai":{"ask":{"models":{"claude":"opus"}}}}}`, `{"prefs":{"ai":{"ask":{"effort":"high","models":{"codex":"sol"}}}}}`} {
		if _, e = a.execute("prefs", httptest.NewRequest("POST", "/", strings.NewReader(body))); e != nil {
			t.Fatal(e)
		}
	}
	if ask := db.p.AI.Ask; db.p.Backup != "/new" || db.p.Server != "lab" || ask.Effort != "high" || ask.Models["claude"] != "opus" || ask.Models["codex"] != "sol" {
		t.Fatal(db.p)
	}
}

// The changed keys replace each other whole, stay through other settings and a restart, and are checked.
func TestShortcutSettings(t *testing.T) {
	root := t.TempDir()
	db, e := openStore(root)
	if e != nil {
		t.Fatal(e)
	}
	a := &App{Store: db}
	save := func(body string) error {
		_, e := a.execute("prefs", httptest.NewRequest("POST", "/", strings.NewReader(body)))
		return e
	}
	for _, body := range []string{`{"prefs":{"keys":{"today":"J","search":""}}}`, `{"prefs":{"keys":{"today":"mod shift ArrowUp","save":""}}}`, `{"prefs":{"server":"lab"}}`} {
		if e = save(body); e != nil {
			t.Fatal(e)
		}
	}
	for _, bad := range []string{"mod Tab", "J K", "shift mod J"} {
		if save(`{"prefs":{"keys":{"today":"`+bad+`"}}}`) == nil {
			t.Fatal("accepted", bad)
		}
	}
	again, e := openStore(root)
	if e != nil {
		t.Fatal(e)
	}
	if want := map[string]string{"today": "mod shift ArrowUp", "save": ""}; !maps.Equal(again.p.Keys, want) {
		t.Fatal(again.p.Keys)
	}
	if e = save(`{"prefs":{"keys":{}}}`); e != nil || len(db.p.Keys) != 0 {
		t.Fatal(e, db.p.Keys)
	}
}
func TestEditFileOnlyPost(t *testing.T) {
	d := HubData{People: map[string]Member{"me": {ID: "me"}}, Rooms: map[string]Room{"r": {ID: "r", Owner: "me", People: []string{"me"}, Posts: []SharedPost{{ID: "p", Author: "me", Created: "c", Date: "2026-01-02", Files: []File{{ID: "f"}}}}}}}
	if _, e := d.change("me", HubRequest{Op: "publish", Room: "r", Post: "p", Secret: "c", Date: "2026-01-03"}); e != nil {
		t.Fatal(e)
	}
	if p := d.Rooms["r"].Posts[0]; p.Date != "2026-01-03" || len(p.Files) != 1 {
		t.Fatal(p)
	}
	if _, e := d.change("me", HubRequest{Op: "publish", Room: "r", Date: "2026-01-03"}); e == nil {
		t.Fatal("empty post accepted")
	}
}
