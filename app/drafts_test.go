package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestResearchNotes(t *testing.T) {
	f, db, opened := fakes(t)
	signIn(t, db, opened, "notion")
	before := "https://www.notion.so/11111111111111111111111111111111"
	page := "https://www.notion.so/22222222222222222222222222222222"
	rowURL := "https://app.notion.com/p/33333333333333333333333333333333"
	db.p.Notion = before
	db.mirror = NotionSync{On: true, Page: pageID(before)}
	queried := false
	f.tool = func(name string, args Obj) (string, error) {
		var out any
		switch name {
		case "notion-fetch":
			out = Obj{"text": "<data-source url=\"collection://44444444-4444-4444-4444-444444444444\"/>"}
		case "notion-query-data-sources":
			raw, _ := json.Marshal(args)
			if !strings.Contains(string(raw), `"mode":"rows"`) || !strings.Contains(string(raw), sample) || !strings.Contains(string(raw), "checkbox_is") || strings.Contains(string(raw), "view_url") {
				t.Fatal(string(raw))
			}
			queried = true
			out = Obj{"results": []Obj{{"url": rowURL, "제목": "정원 기록", "한 줄 요약": "관측 9/180건, 결과 미확인", "date:날짜:start": sample, "하루 일지": "__YES__"}, {"url": rowURL, "date:날짜:start": "2020-01-01", "하루 일지": "__YES__"}, {"url": rowURL, "date:날짜:start": sample, "하루 일지": "__NO__"}}, "has_more": false}
		default:
			t.Fatalf("unexpected write or call %s", name)
		}
		b, _ := json.Marshal(out)
		return string(b), nil
	}
	a := &App{Store: db}
	got, e := a.dailyDraft(context.Background(), Request{Op: "notes", Date: sample, Page: page, Project: "study"})
	check(t, e)
	rows := got["pages"].([]DraftMaterial)
	if !queried || len(rows) != 1 || rows[0].URL != notionAddress(rowURL) || !strings.Contains(rows[0].Text, "9/180") {
		t.Fatal(got)
	}
	if db.p.Notion != before || !db.mirror.On || db.p.ResearchNotes["study"] != page {
		t.Fatal("reference selection changed sync", db.p, db.mirror)
	}
	f.tool = func(name string, args Obj) (string, error) {
		b, _ := json.Marshal(Obj{"text": "<content>Selected text</content>", "url": rowURL})
		return string(b), nil
	}
	got, e = a.dailyDraft(context.Background(), Request{Op: "page", Date: sample, Page: rowURL, Title: "Source"})
	check(t, e)
	if m := got["material"].(DraftMaterial); m.Text != "Selected text" || m.URL != notionAddress(rowURL) {
		t.Fatal(m)
	}
	_, e = db.setPersonalLock(true)
	check(t, e)
	if _, e = a.dailyDraft(context.Background(), Request{Op: "page", Date: sample, Page: rowURL}); !errors.Is(e, lockMessage) {
		t.Fatal(e)
	}
}

func TestDailyDraftSelectedSources(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake CLI is a shell script")
	}
	bin, seen := t.TempDir(), t.TempDir()
	put(t, filepath.Join(bin, "claude"), "#!/bin/sh\nprintf '%s\\n' \"$@\" > "+shellq(filepath.Join(seen, "args"))+"\ncat > "+shellq(filepath.Join(seen, "input"))+`\necho '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"- 관측 9/180건을 마쳤고 결과는 미확인이다."}}}'
echo '{"type":"result","subtype":"success","is_error":false}'
`)
	// Expand the script's literal first newline.
	b, _ := os.ReadFile(filepath.Join(bin, "claude"))
	put(t, filepath.Join(bin, "claude"), strings.ReplaceAll(string(b), `\necho`, "\necho"))
	check(t, os.Chmod(filepath.Join(bin, "claude"), 0700))
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	db := fixture(t)
	_, e := db.setPersonalLock(false)
	check(t, e)
	check(t, db.entry(sample, Entry{Work: "기존 일지", Learn: "개인 해석 비공개", Projects: []string{"study"}}, ""))
	a := &App{Store: db}
	req := Request{Op: "create", Date: sample, Project: "study", Where: "claude", Mode: "", Ask: "low", Sources: []DraftMaterial{{Title: "노트 [1]", URL: "https://www.notion.so/33333333333333333333333333333333", Text: "관측 9/180건, 결과 미확인"}}}
	got, e := a.dailyDraft(context.Background(), req)
	check(t, e)
	s := got["draft"].(Suggestion)
	if s.Date != sample || s.ProjectID == nil || *s.ProjectID != "study" || s.Learn != "" || len(s.Next) > 0 || !strings.Contains(s.Text, `[노트 \[1\]](https://www.notion.so/33333333333333333333333333333333)`) {
		t.Fatal(s)
	}
	if len(inbox(db.root, db.s.Accepted)) != 1 || db.s.Entries[sample].Work != "기존 일지" || db.s.Entries[sample].Learn != "개인 해석 비공개" {
		t.Fatal("draft wrote journal")
	}
	sent, _ := os.ReadFile(filepath.Join(seen, "input"))
	args, _ := os.ReadFile(filepath.Join(seen, "args"))
	if !strings.Contains(string(sent), sample) || strings.Contains(string(sent), "개인 해석 비공개") || strings.Contains(string(args), "--resume") || strings.Contains(string(args), "--mcp-config") {
		t.Fatal(string(sent), string(args))
	}
	req.Sources[0].URL = "https://example.org/33333333333333333333333333333333"
	if _, e = a.dailyDraft(context.Background(), req); e == nil {
		t.Fatal("accepted foreign source")
	}
	req.Sources[0].URL = ""
	req.Sources[0].Folder = "missing"
	if _, e = a.dailyDraft(context.Background(), req); e == nil {
		t.Fatal("accepted missing folder")
	}
}

func TestDailyDraftFolder(t *testing.T) {
	db := fixture(t)
	_, e := db.setPersonalLock(false)
	check(t, e)
	dir := t.TempDir()
	put(t, filepath.Join(dir, "notes.md"), "selected file")
	db.p.Folders = []Folder{{ID: "lab", Name: "Field notes", Path: dir}}
	a := &App{Store: db}
	out, e := a.dailyDraft(context.Background(), Request{Op: "folder", ID: "lab", Date: sample, Path: "notes.md"})
	check(t, e)
	m := out["material"].(DraftMaterial)
	if m.Folder != "lab" || !strings.Contains(m.Text, "selected file") {
		t.Fatal(m)
	}
	if _, e = a.dailyDraft(context.Background(), Request{Op: "folder", ID: "lab", Date: sample, Path: "../private.txt"}); e == nil {
		t.Fatal("accepted outside path")
	}
}

func TestDailyDraftLockStopsGeneration(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake CLI is a shell script")
	}
	bin, seen := t.TempDir(), filepath.Join(t.TempDir(), "started")
	put(t, filepath.Join(bin, "claude"), "#!/bin/sh\ncat >/dev/null\ntouch "+shellq(seen)+"\nsleep 30\n")
	check(t, os.Chmod(filepath.Join(bin, "claude"), 0700))
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	db := fixture(t)
	_, e := db.setPersonalLock(false)
	check(t, e)
	a := &App{Store: db}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		_, e := a.dailyDraft(ctx, Request{Op: "create", Date: sample, Where: "claude", Ask: "low", Sources: []DraftMaterial{{Title: "관측", URL: "https://www.notion.so/33333333333333333333333333333333", Text: "선택 내용"}}})
		finished <- e
	}()
	ready := false
	for range 200 {
		if _, e = os.Stat(seen); e == nil {
			ready = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !ready {
		t.Fatal("fake CLI did not start")
	}
	_, e = db.setPersonalLock(true)
	check(t, e)
	a.stopAnswers()
	select {
	case e := <-finished:
		if e == nil {
			t.Fatal("locked generation succeeded")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("generation did not stop")
	}
	if len(inbox(db.root, db.s.Accepted)) != 0 {
		t.Fatal("locked generation queued a draft")
	}
}
