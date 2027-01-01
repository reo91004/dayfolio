package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// fakeHome gives the test its own default journal folder and no DAYFOLIO_HOME.
func fakeHome(t *testing.T) (home, folder string) {
	t.Helper()
	home, e := filepath.EvalSymlinks(t.TempDir())
	check(t, e)
	t.Setenv("DAYFOLIO_HOME", "")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("APPDATA", filepath.Join(home, "AppData"))
	for _, v := range []string{"OneDrive", "OneDriveConsumer", "OneDriveCommercial"} {
		t.Setenv(v, "")
	}
	folder, e = dataDir()
	check(t, e)
	return home, folder
}

// start is what the program does at a start.
func startStore(t *testing.T) *Store {
	t.Helper()
	root, e := dataDir()
	check(t, e)
	db, e := openStore(root)
	check(t, e)
	check(t, db.removeMoved())
	return db
}

func (db *Store) stop() {
	if db.held != nil {
		db.held.Close()
	}
}

// secrets keeps sign-ins in memory, named after the folder like the system's stores.
func secrets(t *testing.T) map[string]string {
	save, load, remove := secretSave, secretLoad, secretDelete
	kept := map[string]string{}
	secretSave = func(root, name, value string) (bool, error) { kept[name+" "+root] = value; return false, nil }
	secretLoad = func(root, name string) (string, error) {
		if v, ok := kept[name+" "+root]; ok {
			return v, nil
		}
		return "", os.ErrNotExist
	}
	secretDelete = func(root, name string) error { delete(kept, name+" "+root); return nil }
	t.Cleanup(func() { secretSave, secretLoad, secretDelete = save, load, remove })
	return kept
}

func filled(t *testing.T, db *Store) File {
	t.Helper()
	work(t, db, sample, "옮길 글")
	db.Lock()
	check(t, db.attach(sample, "note", "n.md", strings.NewReader("attached"), 50))
	db.Unlock()
	check(t, atom(db.path("inbox", "abc.json"), []byte(`{"id":"abc","date":"2026-12-29"}`)))
	check(t, atom(db.path("my-own-note.txt"), []byte("mine")))
	check(t, db.keep("google", link{Method: "oauth"}, grant{Access: "token"}))
	return db.s.Entries[sample].Files[0]
}

func whole(t *testing.T, db *Store, doc File) {
	t.Helper()
	if db.s.Entries[sample].Work != "옮길 글" {
		t.Fatal(db.root, db.s.Entries)
	}
	check(t, verifyObject(db.file("", doc), doc))
	for _, p := range []string{"inbox/abc.json", "my-own-note.txt", "history"} {
		if _, e := os.Stat(db.path(p)); e != nil {
			t.Fatal(e)
		}
	}
}

func TestMoveJournalFolder(t *testing.T) {
	home, first := fakeHome(t)
	kept := secrets(t)
	db := startStore(t)
	doc := filled(t, db)
	// The pointer must not be copied, and an empty folder is used as it is.
	empty := filepath.Join(home, "drive", "empty")
	check(t, os.MkdirAll(empty, 0700))
	dest, e := db.destination(empty)
	check(t, e)
	if dest != empty {
		t.Fatal(dest)
	}
	check(t, db.relocate(dest))
	if db.root != dest || kept["google "+dest] == "" {
		t.Fatal(db.root, kept)
	}
	// A draft written by a tool that still had the old folder.
	check(t, atom(filepath.Join(first, "inbox", "late.json"), []byte("{}")))
	db.stop()
	db = startStore(t)
	whole(t, db, doc)
	if _, e = os.Stat(db.path("inbox", "late.json")); e != nil || db.root != dest {
		t.Fatal("the late draft was lost", e)
	}
	if list, _ := entries(first, []string{pointerName}); len(list) != 0 {
		t.Fatal("the old folder is still there", list)
	}
	if kept["google "+first] != "" || kept["google "+dest] == "" {
		t.Fatal(kept)
	}

	// Into a folder that holds other things, then back to the default place.
	full := filepath.Join(home, "stuff")
	check(t, atom(filepath.Join(full, "unrelated.txt"), []byte("keep")))
	next, e := db.destination(full)
	check(t, e)
	if next != filepath.Join(full, "Dayfolio") {
		t.Fatal(next)
	}
	check(t, db.relocate(next))
	db.stop()
	db = startStore(t)
	whole(t, db, doc)
	if _, e = os.Stat(dest); e == nil {
		t.Fatal("the old folder is still there")
	}
	back, e := db.destination(filepath.Dir(first))
	check(t, e)
	if back != first {
		t.Fatal(back, first)
	}
	check(t, db.relocate(back))
	db.stop()
	db = startStore(t)
	whole(t, db, doc)
	if _, e = os.Stat(filepath.Join(first, pointerName)); e == nil || db.root != first {
		t.Fatal("still pointing elsewhere", db.root)
	}
	if b, e := os.ReadFile(filepath.Join(full, "unrelated.txt")); e != nil || string(b) != "keep" {
		t.Fatal("another file was touched", e)
	}
}

// A crash at any step leaves one complete journal that the app opens.
func TestMoveInterrupted(t *testing.T) {
	home, first := fakeHome(t)
	secrets(t)
	db := startStore(t)
	doc := filled(t, db)
	to := filepath.Join(home, "new")

	// In the middle of copying: the pointer still names the old folder, and the next try starts over.
	check(t, atom(filepath.Join(to, movingMark), nil))
	check(t, atom(filepath.Join(to, "journal.json"), []byte("half")))
	again := startStore(t)
	whole(t, again, doc)
	if again.root != first {
		t.Fatal(again.root)
	}
	dest, e := db.destination(to)
	check(t, e)
	if dest != to {
		t.Fatal(dest)
	}

	// A copy that fails leaves the old folder in use and nothing behind.
	check(t, os.Chmod(db.path("my-own-note.txt"), 0))
	if runtime.GOOS != "windows" && os.Getuid() != 0 {
		if e = db.relocate(dest); e == nil || db.root != first {
			t.Fatal("moved without a file", e)
		}
		if _, e = os.Stat(filepath.Join(first, "journal.json")); e != nil {
			t.Fatal("the old journal was retired", e)
		}
		if _, e = os.Stat(to); e != nil {
			t.Fatal("a folder that was there is gone", e)
		}
		if list, _ := entries(to, nil); len(list) != 0 {
			t.Fatal(list)
		}
	}
	check(t, os.Chmod(db.path("my-own-note.txt"), 0600))

	// Right after the pointer changed: the new folder is complete, the old one goes at the next start.
	check(t, db.relocate(dest))
	check(t, atom(filepath.Join(to, movingMark), nil))
	db.stop()
	// Closed before the next start: only the new folder looks like the journal.
	if _, e = os.Stat(filepath.Join(first, "journal.json")); e == nil {
		t.Fatal("two folders look current")
	}
	// Closed even before the old file was renamed.
	check(t, os.Rename(filepath.Join(first, retiredName), filepath.Join(first, "journal.json")))
	db = startStore(t)
	whole(t, db, doc)
	if _, e = os.Stat(filepath.Join(to, movingMark)); e == nil || db.root != to {
		t.Fatal(db.root)
	}

	// The drive is not connected.
	db.stop()
	check(t, os.Rename(to, to+".away"))
	root, e := dataDir()
	if e == nil || root != first || !strings.Contains(e.Error(), to) {
		t.Fatal(root, e)
	}
	if _, e = os.Stat(filepath.Join(first, "journal.json")); e == nil {
		t.Fatal("an empty journal was started")
	}
	// A tool registered before the move fails at the call and finds the folder once it is back.
	var out bytes.Buffer
	call := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"suggest_entry","arguments":{"text":"x"}}}` + "\n"
	mcp(dataDir, false, nil, strings.NewReader(call), &out)
	if !strings.Contains(out.String(), `"isError":true`) {
		t.Fatal(out.String())
	}
	check(t, os.Rename(to+".away", to))
	out.Reset()
	mcp(dataDir, false, nil, strings.NewReader(call), &out)
	if list, _ := entries(filepath.Join(to, "inbox"), nil); len(list) != 2 {
		t.Fatal(out.String(), list)
	}
}

// A move deletes nothing that the journal does not also have in its new place.
func TestMoveKeepsOtherFiles(t *testing.T) {
	home, first := fakeHome(t)
	secrets(t)
	// The default folder is a link to another drive, as people did before there was a move.
	drive := filepath.Join(home, "drive")
	check(t, os.MkdirAll(drive, 0700))
	check(t, os.MkdirAll(filepath.Dir(first), 0700))
	if e := os.Symlink(drive, first); e != nil {
		t.Skip(e)
	}
	db := startStore(t)
	doc := filled(t, db)
	check(t, atom(db.path("webview", "cache"), []byte("x")))
	move := func(to string) {
		t.Helper()
		check(t, os.MkdirAll(to, 0700))
		dest, e := db.destination(to)
		check(t, e)
		check(t, db.relocate(dest))
	}
	restart := func() {
		t.Helper()
		db.stop()
		db = startStore(t)
		whole(t, db, doc)
	}
	outer := filepath.Join(home, "outer")
	inner := filepath.Join(outer, "inner")
	move(inner)
	// Before the old folder is removed, something else is put there.
	check(t, atom(filepath.Join(drive, "photo.jpg"), []byte("only copy")))
	restart()
	if list, _ := entries(drive, []string{pointerName}); len(list) != 1 || list[0] != "photo.jpg" {
		t.Fatal(list)
	}
	// The folder around the journal still has the mark of an earlier try that ended halfway.
	check(t, atom(filepath.Join(outer, movingMark), nil))
	check(t, atom(filepath.Join(outer, "journal.json"), []byte("half")))
	check(t, atom(filepath.Join(outer, "thesis.txt"), []byte("only copy")))
	dest, e := db.destination(outer)
	check(t, e)
	if e = db.relocate(dest); e == nil {
		t.Fatal("moved into a folder with other files")
	}
	whole(t, db, doc)
	if b, _ := os.ReadFile(filepath.Join(outer, "thesis.txt")); string(b) != "only copy" {
		t.Fatal("another file is gone")
	}
	restart()
	if copyChecked(db.path("my-own-note.txt"), filepath.Join(outer, "thesis.txt")) == nil {
		t.Fatal("a copy replaced a file")
	}
	db.stop()
}

func TestMoveRefused(t *testing.T) {
	home, first := fakeHome(t)
	db := startStore(t)
	mk := func(p ...string) string {
		d := filepath.Join(append([]string{home}, p...)...)
		if filepath.IsAbs(p[0]) {
			d = filepath.Join(p...)
		}
		check(t, os.MkdirAll(d, 0700))
		return d
	}
	other := mk("other", "Dayfolio")
	check(t, atom(filepath.Join(other, "journal.json"), []byte("{}")))
	mk("Library", "Mobile Documents", "com~apple~CloudDocs", "Documents")
	link := filepath.Join(home, "link")
	if e := os.Symlink(mk("Dropbox"), link); e != nil {
		link = filepath.Join(home, "Dropbox")
	}
	for path, say := range map[string]string{
		first:                              "지금 쓰는",
		mk(first, "sub"):                   "안으로는",
		other:                              "다른 Dayfolio",
		filepath.Dir(other):                "다른 Dayfolio",
		mk("Library", "CloudStorage", "x"): "동기화",
		mk("OneDrive - Lab"):               "동기화",
		link:                               "동기화",
		mk("Documents", "notes"):           "iCloud",
		filepath.Join(home, "nothing"):     "전체 경로",
		"relative":                         "전체 경로",
	} {
		if _, e := db.destination(path); e == nil || !strings.Contains(e.Error(), say) {
			t.Error(path, e)
		}
	}
	db.sharing.Key = []byte("x")
	if _, e := db.destination(mk("free")); e == nil || !strings.Contains(e.Error(), "서버") {
		t.Error(e)
	}
	db.sharing.Key = nil
	t.Setenv("DAYFOLIO_HOME", first)
	if _, e := db.destination(mk("free")); e == nil {
		t.Error("moved although DAYFOLIO_HOME wins")
	}
	t.Setenv("DAYFOLIO_HOME", "")

	// The window's requests, with a chooser that is not there and one that was cancelled.
	a := &App{Store: db, restart: make(chan struct{}, 1)}
	was := folderDialog
	defer func() { folderDialog = was }()
	for _, c := range []struct {
		path string
		ok   bool
		want string
	}{{"", false, `{"typed":true}`}, {"", true, `{}`}} {
		folderDialog = func(_ context.Context, prompt string) (string, bool, error) {
			if prompt != "일지를 옮길 폴더를 고르세요" {
				t.Fatal(prompt)
			}
			return c.path, c.ok, nil
		}
		out, e := a.folderAPI(context.Background(), Request{Op: "choose"})
		b, _ := json.Marshal(out)
		if e != nil || string(b) != c.want {
			t.Fatal(string(b), e)
		}
	}
	out, e := a.folderAPI(context.Background(), Request{Op: "move", Path: mk("free")})
	check(t, e)
	if out["dest"] != db.root || len(a.restart) != 1 {
		t.Fatal(out, db.root)
	}
	db.stop()
}
