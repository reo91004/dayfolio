package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestPaperPieces(t *testing.T) {
	pages := []string{strings.Repeat("가", 40001) + "LAST", "", "second page"}
	pieces, empty := paperPieces(pages)
	if len(pieces) != 2 || !reflect.DeepEqual(empty, []int{2}) {
		t.Fatal(pieces, empty)
	}
	all := pieces[0].text + pieces[1].text
	if strings.Count(all, "가") != 40001 || !strings.Contains(all, "LAST") || !strings.Contains(all, "second page") || !reflect.DeepEqual(pieces[1].pages, []int{1, 3}) {
		t.Fatal("missing source")
	}
	for _, piece := range pieces {
		if len([]rune(piece.text)) > 36000 {
			t.Fatal("oversized piece")
		}
	}
	for _, s := range []string{"논문 전체 요약해줘", "전체 요약", "이 논문 전체를 요약해 주세요", "summarize the entire paper"} {
		if !wantsSummary(s) {
			t.Error("missed", s)
		}
	}
	for _, s := range []string{"논문 요약", "이 논문 2쪽만 요약", "논문 3장 전체를 요약해줘", "논문을 요약하지 말고", "왜 전체 요약을 못하니?", "summarize page 2 of the whole paper", "이 구절 요약"} {
		if wantsSummary(s) {
			t.Error("expanded", s)
		}
	}
}

func TestPaperEvidence(t *testing.T) {
	pages := []string{"A long exact source sentence. Another distinct statement. duplicated words. duplicated words.", "Different page."}
	m := message{Text: "하나【p. 1|A long exact source sentence.】 둘【p. 1|Another distinct statement.】 셋【p. 1|duplicated words.】 넷【p. 2|Not in this page】 다섯【p. 3|nonexistent page】"}
	evidence(&m, pages)
	if len(m.Citations) != 2 || m.Citations[0].At != 2 || m.Citations[1].At != 10 || strings.Contains(m.Text, "【") {
		t.Fatal(m)
	}
	if !strings.Contains(m.Text, "셋(p. 1)") || !strings.Contains(m.Text, "넷(p. 2)") {
		t.Fatal(m.Text)
	}
	original := chat{Messages: []message{m}}
	packed := talks{Chats: map[string]chat{"chat-example": original}}
	b := packed.pack()
	restored, e := unpackTalks(b)
	if e != nil || !alike(restored, packed) {
		t.Fatal(e, "citation sync mismatch")
	}
}

func TestSummarizePaper(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake CLI is a shell script")
	}
	dir := t.TempDir()
	cli := filepath.Join(dir, "fake-claude")
	put(t, cli, `#!/bin/sh
in=$(cat)
n=0; test ! -f `+shellq(filepath.Join(dir, "count"))+` || n=$(cat `+shellq(filepath.Join(dir, "count"))+`)
n=$((n+1)); echo "$n" > `+shellq(filepath.Join(dir, "count"))+`
printf '%s' "$in" > `+shellq(dir)+`/prompt-$n
case "$in" in *FAIL_SOURCE*) echo '{"type":"result","is_error":true,"result":"failed input","subtype":"error"}'; exit 1;; esac
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Summary of source. 【p. 1|A long exact source sentence.】"}}}'
echo '{"type":"result","is_error":false,"subtype":"success"}'
`)
	os.Chmod(cli, 0700)
	db, e := openStore(filepath.Join(dir, "journal"))
	if e != nil {
		t.Fatal(e)
	}
	a := &App{Store: db}
	out := &reply{emit: func(Obj) {}}
	pages := []string{"A long exact source sentence." + strings.Repeat("가", 40001), "", "The final page ends with TAIL"}
	e = a.summarizePaper(context.Background(), pages, "전체 요약", "claude", cli, "", "low", out)
	if e != nil {
		t.Fatal(e)
	}
	if out.Coverage.Complete || !out.Coverage.Finished || !reflect.DeepEqual(out.Coverage.Sent, []int{1, 3}) || !reflect.DeepEqual(out.Coverage.Empty, []int{2}) {
		t.Fatal(out.Coverage)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "prompt-2"))
	if !strings.Contains(string(b), "TAIL") {
		t.Fatal("last page not supplied")
	}
	b, _ = os.ReadFile(filepath.Join(dir, "prompt-3"))
	if !strings.Contains(string(b), "Synthesize") {
		t.Fatal("no synthesis")
	}
	evidence(&out.message, pages)
	if len(out.Citations) != 1 {
		t.Fatal(out.Text)
	}
	out = &reply{emit: func(Obj) {}}
	e = a.summarizePaper(context.Background(), []string{"A long exact source sentence."}, "전체 요약", "claude", cli, "", "low", out)
	if e != nil || !out.Coverage.Complete || !out.Coverage.Finished {
		t.Fatal(e, out.Coverage)
	}
	out = &reply{emit: func(Obj) {}}
	e = a.summarizePaper(context.Background(), []string{strings.Repeat("a", 35977), "FAIL_SOURCE"}, "전체 요약", "claude", cli, "", "low", out)
	if e == nil || out.Coverage.Complete || !out.Coverage.Finished || !reflect.DeepEqual(out.Coverage.Sent, []int{1}) {
		t.Fatal(e, out.Coverage)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	data, err := os.ReadFile(cli)
	if err != nil {
		t.Fatal(err)
	}
	put(t, filepath.Join(dir, "claude"), string(data))
	os.Chmod(filepath.Join(dir, "claude"), 0700)
	if _, err = a.setPersonalLock(false); err != nil {
		t.Fatal(err)
	}
	a.stopping = make(chan struct{})
	atom(a.path("assistant", paperConsent), []byte(consentText))
	source := []string{"A long exact source sentence."}
	payload, _ := json.Marshal(source)
	atom(a.path("assistant", "papers", paperSHA, "text.json"), payload)
	request, _ := json.Marshal(Obj{"paper": paperSHA, "chat": "summary-test", "name": "garden.pdf", "tool": "claude", "effort": "low", "text": "문제와 결과를 정리해 줘", "summary": true, "date": "2027-01-01"})
	response := httptest.NewRecorder()
	a.ask(response, httptest.NewRequest("POST", "/", bytes.NewReader(request)))
	if response.Code != 200 || !strings.Contains(response.Body.String(), `"complete":true`) {
		t.Fatal(response.Code, response.Body.String())
	}
	stored, err := a.loadChat(talkKey(paperSHA, "summary-test", false))
	if err != nil || len(stored.Messages) != 2 || stored.Messages[1].Coverage == nil || !stored.Messages[1].Coverage.Complete || len(stored.Messages[1].Citations) != 1 || strings.Contains(stored.Messages[1].Text, "【") {
		t.Fatal(err, stored)
	}
	b, _ = json.Marshal(out.message)
	if !strings.Contains(string(b), `"complete":false`) {
		t.Fatal(string(b))
	}
}
