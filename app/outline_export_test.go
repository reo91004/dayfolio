package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOutlineExport(t *testing.T) {
	a := &App{Store: fixture(t)}
	_, e := a.setPersonalLock(true)
	check(t, e)
	dir, ignored := t.TempDir(), t.TempDir()
	old := folderDialog
	t.Cleanup(func() { folderDialog = old })
	folderDialog = func(_ context.Context, prompt string) (string, bool, error) {
		if prompt != "목차표 Markdown을 저장할 폴더를 고르세요" {
			t.Fatal(prompt)
		}
		if !a.TryLock() {
			t.Fatal("journal locked while choosing")
		}
		a.Unlock()
		if !a.extMu.TryLock() {
			t.Fatal("privacy locked while choosing")
		}
		a.extMu.Unlock()
		return dir, true, nil
	}
	call := func(title, text string) (Obj, error) {
		data, err := json.Marshal(Request{Title: title, Text: text, Path: ignored})
		check(t, err)
		return a.execute("outline-export", httptest.NewRequest("POST", "/api/outline-export", strings.NewReader(string(data))))
	}
	for _, want := range []string{"목차표.md", "목차표 2.md"} {
		out, err := call("목차표", "# "+want+"\n")
		check(t, err)
		path := out["path"].(string)
		if path != filepath.Join(dir, want) {
			t.Fatal(out)
		}
		b, err := os.ReadFile(path)
		check(t, err)
		if string(b) != "# "+want+"\n" {
			t.Fatal(string(b))
		}
	}
	original, err := os.ReadFile(filepath.Join(dir, "목차표.md"))
	check(t, err)
	if string(original) != "# 목차표.md\n" {
		t.Fatal("overwrote original")
	}
	for _, title := range []string{"../../outside", `..\outside`, "CON", "", "bad\x00name", strings.Repeat("한", 100)} {
		out, err := call(title, "safe")
		check(t, err)
		path := out["path"].(string)
		if filepath.Dir(path) != dir || filepath.Ext(path) != ".md" {
			t.Fatal(path)
		}
	}
	entries, err := os.ReadDir(ignored)
	check(t, err)
	if len(entries) != 0 {
		t.Fatal("used request path")
	}
	failure := errors.New("chooser failed")
	for _, tc := range []struct {
		name, path string
		available  bool
		err        error
		want       string
	}{
		{"cancel", "", true, nil, `{}`},
		{"unavailable", "", false, nil, `{"typed":true}`},
		{"chooser failure", "", true, failure, ""},
		{"save failure", filepath.Join(dir, "missing"), true, nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			folderDialog = func(context.Context, string) (string, bool, error) { return tc.path, tc.available, tc.err }
			out, err := call("outline", "# text")
			if tc.want == "" {
				if err == nil {
					t.Fatal("failure hidden", out)
				}
				return
			}
			check(t, err)
			data, err := json.Marshal(out)
			check(t, err)
			if string(data) != tc.want {
				t.Fatal(string(data))
			}
		})
	}
}
