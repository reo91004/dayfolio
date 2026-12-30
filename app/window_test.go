package main

import (
	"bufio"
	"context"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowHearsChangesAndIsMissed(t *testing.T) {
	a := &App{Store: fixture(t), prefix: "/secret/", windows: map[chan struct{}]bool{}, left: make(chan struct{}, 2), stopping: make(chan struct{})}
	a.changed = a.notify
	srv := httptest.NewServer(a)
	defer srv.Close()
	a.host = strings.TrimPrefix(srv.URL, "http://")
	a.last = time.Now()
	ctx, leave := context.WithCancel(context.Background())
	req := httptest.NewRequestWithContext(ctx, "GET", srv.URL+"/secret/events", nil)
	req.RequestURI = ""
	res, e := srv.Client().Do(req)
	check(t, e)
	in := bufio.NewReader(res.Body)
	next := func() string {
		for {
			line, e := in.ReadString('\n')
			check(t, e)
			if line != "\n" {
				return line
			}
		}
	}
	if next() != "retry: 1000\n" {
		t.Fatal("no greeting")
	}
	// A draft written by the separate program that Codex or Claude Code starts.
	check(t, os.WriteFile(filepath.Join(a.root, ".active"), []byte("http://"+a.host+"/0123456789abcdef0123456789abcdef/"), 0600))
	a.prefix = "/0123456789abcdef0123456789abcdef/"
	_, e = callTool(a.root, false, nil, "suggest_entry", []byte(`{"text":"done"}`))
	check(t, e)
	if next() != "data: changed\n" {
		t.Fatal("the window did not hear about the draft")
	}
	a.closed = true
	if a.expired() {
		t.Fatal("stopped while a window is open")
	}
	a.parent = true
	leave()
	select {
	case <-a.left:
	case <-time.After(5 * time.Second):
		t.Fatal("did not notice that the window left")
	}
	if a.last = time.Now().Add(-time.Hour); a.expired() {
		t.Fatal("stopped although the desktop window is still there")
	}
	a.parent, a.last = false, time.Now()
	if !a.expired() {
		t.Fatal("kept running after the desktop window quit")
	}
	a.closed = false
	if a.expired() {
		t.Fatal("a reload must not stop the app")
	}
}

func TestSaveCopyKeepsExistingFiles(t *testing.T) {
	dir := t.TempDir()
	for _, want := range []string{"note.md", "note 2.md", "note 3.md"} {
		p, e := saveCopy(dir, "note.md", strings.NewReader(want))
		check(t, e)
		b, _ := os.ReadFile(p)
		if filepath.Base(p) != want || string(b) != want {
			t.Fatal(p, string(b))
		}
	}
	p, e := saveCopy(dir, "../../out", strings.NewReader(""))
	check(t, e)
	if filepath.Dir(p) != dir {
		t.Fatal(p)
	}
	a := &App{Store: fixture(t)}
	// A PDF that the window made comes as it is.
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	r := httptest.NewRequest("POST", "/api/download?name="+url.QueryEscape("논문 (내 주석).pdf"), strings.NewReader("%PDF-\x00\xff"))
	r.Header.Set("Content-Type", "application/octet-stream")
	_, e = a.execute("download", r)
	check(t, e)
	if b, _ := os.ReadFile(filepath.Join(dir, "Downloads", "논문 (내 주석).pdf")); string(b) != "%PDF-\x00\xff" {
		t.Fatalf("%q", b)
	}
	if _, e := a.openOutside(Request{Link: "file:///etc/passwd"}); e == nil {
		t.Fatal("opened a local address")
	}
}
