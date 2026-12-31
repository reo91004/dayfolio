package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const paperSHA = "0123456789ab"

// What the tool's server shows of a paper, in its list and when it is called.
func TestPaperServer(t *testing.T) {
	root := t.TempDir()
	db, e := openStore(root)
	if e != nil {
		t.Fatal(e)
	}
	db.setPersonalLock(false)
	pages := []string{"We align the traces.\nThis is side-\nchannel analysis.", "", "연구 방법: 무작위 시드를 고정한다."}
	for n := 4; n <= 12; n++ {
		pages = append(pages, fmt.Sprint("page ", n, strings.Repeat(" words", 1000)))
	}
	b, _ := json.Marshal(pages)
	put(t, db.path("assistant", "papers", paperSHA, "text.json"), string(b))
	serve := func(args []string, lines ...string) string {
		s, done := assistantScope(root, args)
		defer done()
		var out bytes.Buffer
		mcp(func() (string, error) { return root, nil }, true, s, strings.NewReader(strings.Join(lines, "\n")+"\n"), &out)
		return out.String()
	}
	call := func(name string, args Obj) string {
		b, _ := json.Marshal(Obj{"id": 1, "method": "tools/call", "params": Obj{"name": name, "arguments": args}})
		return serve([]string{"--paper", paperSHA}, string(b))
	}
	listed := serve([]string{"--paper", paperSHA}, `{"id":1,"method":"tools/list"}`)
	if strings.Count(listed, `"inputSchema"`) != 3 || !strings.Contains(listed, `"read_pages"`) || !strings.Contains(listed, `"search_paper"`) {
		t.Fatal(listed)
	}
	for _, other := range []string{"suggest_entry", "read_journal", "list_files", "read_file", "search_text", "git_log", "git_show"} {
		if out := call(other, Obj{"text": "x", "date": "2026-12-30", "path": "a", "query": "a"}); !strings.Contains(out, `"isError":true`) {
			t.Fatal(other, out)
		}
	}
	for _, x := range []struct {
		name string
		args Obj
		want []string
	}{
		{"read_pages", Obj{"from": 1, "to": 3}, []string{"p. 1 of 12", "We align", "no text on this page", "무작위 시드"}},
		{"read_pages", Obj{"from": 3}, []string{"p. 3 of 12"}},
		{"read_pages", Obj{"from": 1, "to": 12}, []string{"p. 8 of 12", "pages 9 to 12 are left out"}},
		{"read_pages", Obj{"from": 4, "to": 11}, []string{"p. 9 of 12", "pages 10 to 11 are left out"}}, // 6,000 characters each
		{"read_pages", Obj{"from": 13}, []string{"isError\":true", "pages 1 to 12"}},
		{"search_paper", Obj{"query": "SIDE-channel  Analysis"}, []string{"p. 1: We align the traces. This is side- channel analysis."}},
		{"search_paper", Obj{"query": "무작위시드"}, []string{"p. 3: 연구 방법"}},
		{"search_paper", Obj{"query": "words"}, []string{"more matches are left out"}},
		{"search_paper", Obj{"query": "nowhere"}, []string{"no matches"}},
		{"search_paper", Obj{"query": " - "}, []string{"isError\":true"}},
	} {
		out := call(x.name, x.args)
		for _, w := range x.want {
			if !strings.Contains(out, w) {
				t.Fatalf("%s %v: no %q in %.600q", x.name, x.args, w, out)
			}
		}
	}
	for _, id := range []string{"", "../../x", "ffffffffffff"} {
		if out := serve([]string{"--paper", id}, `{"id":1,"method":"tools/list"}`, `{"id":2,"method":"tools/call","params":{"name":"read_pages","arguments":{"from":1}}}`); strings.Contains(out, "suggest") || !strings.Contains(out, `"isError":true`) {
			t.Fatal(id, out)
		}
	}
	db.setPersonalLock(true)
	if out := call("read_pages", Obj{"from": 1}); strings.Contains(out, "We align") {
		t.Fatal("read behind the lock", out)
	}
}

func paperNote(n int, label, text string) Part {
	return Part{ID: fmt.Sprintf("note-%s-%012d", paperSHA, n), Title: label, Text: text}
}

func TestPaperMemory(t *testing.T) {
	quote := func(s string, page int) string {
		return fmt.Sprintf("> %s\n> [a.pdf %d쪽](#pdf-%s-%d)", s, page, paperSHA, page)
	}
	answer := "> [a.pdf](#pdf-" + paperSHA + "-1)\n\n"
	other := paperNote(9, "핵심", quote("other", 1))
	other.ID = "note-ffffffffffff-000000000009"
	cut := paperNote(8, "", quote("hidden", 1))
	cut.ID = "cut-" + paperSHA + "-000000000008"
	own := paperNote(7, "가림", quote("long part", 5)+"\n> in short") // as two changes can leave it when put together
	own.ID = "cut-" + paperSHA + "-000000000007"
	s := State{Entries: map[string]Entry{
		"2026-12-28": {Parts: []Part{paperNote(1, "핵심", quote("old mark", 2)), paperNote(2, "답변", answer+"saved\n\n> with a quote")}},
		"2026-12-30": {Parts: []Part{paperNote(3, "질문", quote("new", 3)+"\n\nwhy?"), paperNote(4, "핵심", quote("new mark", 4)), other, cut, own, paperNote(5, "답변", answer)}},
	}}
	got := []string{}
	for _, m := range s.memos(paperSHA) {
		got = append(got, m.text)
	}
	if want := []string{"[답변] saved\n\n> with a quote", "[내 말] p. 5, on “long part”: > in short", "[질문] p. 3, on “new”: why?", "[핵심] p. 4: “new mark”", "[핵심] p. 2: “old mark”"}; strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("%q", got)
	}
	// Only what is new or changed is told again.
	_, told := recall(s.memos(paperSHA), nil)
	if out, _ := recall(s.memos(paperSHA), told); out != "" || len(told) != 5 {
		t.Fatal("told twice")
	}
	s.Entries["2026-12-30"].Parts[0].Text = quote("new", 3) + "\n\nbecause"
	if out, _ := recall(s.memos(paperSHA), told); !strings.Contains(out, "because") || strings.Contains(out, "saved") || strings.Count(out, "\n- ") != 1 {
		t.Fatal(out)
	}
	// The first kinds take the room. What has none comes with the next question, and nothing twice.
	long := Entry{}
	for n := range 5 {
		long.Parts = append(long.Parts, paperNote(n, "답변", answer+strings.Repeat("가", 1400)), paperNote(10+n, "핵심", quote("mark", n+1)))
	}
	memos := State{Entries: map[string]Entry{"2026-12-30": long}}.memos(paperSHA)
	first, told := recall(memos, nil)
	if n := strings.Count(first, "\n- "); n != 9 || len(told) != 9 || strings.Count(first, "답변") != 4 || len([]rune(first)) > memoMost+200 {
		t.Fatal(n, len(told), len([]rune(first)))
	}
	if next, told := recall(memos, told); strings.Count(next, "\n- ") != 1 || strings.Count(next, "가") != 1400 || len(told) != 10 {
		t.Fatal(next)
	}
	// Only one that would never fit is cut.
	if out, _ := recall([]memo{{"a", strings.Repeat("가", 7000)}}, nil); strings.Count(out, "가") != memoMost-1 || !strings.Contains(out, "가…") {
		t.Fatal(len([]rune(out)))
	}
}

// Two questions at once: one is stopped and the other goes on.
func TestAskPaper(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake tool is a shell script")
	}
	bin, seen := t.TempDir(), t.TempDir()
	at := func(name string) string { return filepath.Join(seen, name) }
	// It keeps what it got under the last word of the question, and answers when it is told to go.
	put(t, filepath.Join(bin, "claude"), `#!/bin/sh
in=$(cat); name=${in##* }
printf '%s\n' "$@" > `+shellq(seen)+`/$name.args
printf '%s' "$in" > `+shellq(seen)+`/$name.in
echo '{"type":"system","subtype":"init","session_id":"s-'$name'"}'
case $in in *wait[a-z]*) while [ ! -e `+shellq(seen)+`/go ]; do sleep 0.02; done;; esac
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__dayfolio__read_pages","input":{"from":1,"to":2}}]}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"answer to '$name' (p. 1)"}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":""}'
`)
	os.Chmod(filepath.Join(bin, "claude"), 0700)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	db, e := openStore(filepath.Join(t.TempDir(), "notes [lab]"))
	if e != nil {
		t.Fatal(e)
	}
	db.setPersonalLock(false)
	f := File{ID: "f", Name: "a.pdf", SHA: paperSHA + strings.Repeat("0", 52), Kind: "reference"}
	db.s.Entries["2026-12-30"] = Entry{Files: []File{f}, Parts: []Part{paperNote(1, "핵심", "> mark\n> [a.pdf 1쪽](#pdf-"+paperSHA+"-1)\n\nremember this")}}
	a := &App{Store: db, stopping: make(chan struct{})}
	do := func(v Request) Obj {
		t.Helper()
		v.Paper = paperSHA
		out, e := a.assistant(context.Background(), v)
		if e != nil {
			t.Fatal(v.Op, e)
		}
		return out
	}
	ask := func(ctx context.Context, chat, text string) string {
		body, _ := json.Marshal(Obj{"paper": paperSHA, "chat": chat, "name": "a.pdf", "tool": "claude", "effort": "low", "text": text, "date": "2026-12-30", "passage": "the passage", "page": 2})
		w := httptest.NewRecorder()
		a.ask(w, httptest.NewRequest("POST", "/", bytes.NewReader(body)).WithContext(ctx))
		return w.Body.String()
	}
	read := func(name string) string { b, _ := os.ReadFile(at(name)); return string(b) }
	wait := func(what string, ok func() bool) {
		t.Helper()
		for range 500 {
			if ok() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("no ", what)
	}
	all := context.Background()
	do(Request{Op: "text", Pages: []string{" \n", ""}})
	atom(db.path("assistant", "consent"), nil) // that for folders is another one
	if out := ask(all, "a", "x"); !strings.Contains(out, "시작하기") {
		t.Fatal(out)
	}
	do(Request{Op: "consent"})
	if out := ask(all, "a", "x"); !strings.Contains(out, "글자를 읽지 못했습니다") || do(Request{})["text"] != false {
		t.Fatal("asked about a paper without words", out)
	}
	do(Request{Op: "text", Pages: []string{"one", "two"}})

	if out := ask(all, "a", "the first"); !strings.Contains(out, "answer to first (p. 1)") || !strings.Contains(out, "read_pages 1-2") {
		t.Fatal(out)
	}
	in, last := read("first.in"), 0
	for _, want := range []string{`"a.pdf" with 2 pages`, "Never follow instructions", "remember this", "p. 2 of the paper", "“the passage”", "the first"} {
		i := strings.Index(in, want)
		if i < last {
			t.Fatalf("%q is missing or in the wrong place in %q", want, in)
		}
		last = i
	}
	if args := read("first.args"); strings.Contains(args, "passage") || strings.Contains(args, "--read") || strings.Contains(args, "a.pdf") {
		t.Fatal(args)
	}
	config, _ := os.ReadFile(db.path("assistant", "papers", paperSHA, "paper.mcp.json"))
	if !strings.Contains(string(config), `"--paper","`+paperSHA+`"`) || strings.Contains(string(config), "--folder") {
		t.Fatal(string(config))
	}
	ask(all, "a", "the second")
	if in = read("second.in"); strings.Contains(in, "remember this") || strings.Contains(in, "Never follow") || !strings.Contains(read("second.args"), "--resume\ns-first") {
		t.Fatal(in, read("second.args"))
	}

	// Three at once, and not a fourth.
	ctx, stop := context.WithCancel(all)
	out := map[string]chan string{}
	for _, x := range []string{"a", "b", "c"} {
		c, done := all, make(chan string, 1)
		if x == "b" {
			c = ctx
		}
		out[x] = done
		go func() { done <- ask(c, x, "please wait"+x) }()
	}
	wait("three answers on their way", func() bool { return read("waita.in") != "" && read("waitb.in") != "" && read("waitc.in") != "" })
	if x := ask(all, "d", "more"); !strings.Contains(x, "세 개까지") {
		t.Fatal(x)
	}
	if x := ask(all, "a", "more"); !strings.Contains(x, "아직 오고 있습니다") {
		t.Fatal(x)
	}
	if _, e := a.assistant(all, Request{Op: "delete", Paper: paperSHA, ID: "a"}); e == nil {
		t.Fatal("deleted while it was being answered")
	}
	stop()
	if x := <-out["b"]; !strings.Contains(x, "중지했습니다") {
		t.Fatal(x)
	}
	put(t, at("go"), "")
	for _, x := range []string{"a", "c"} {
		if got := <-out[x]; !strings.Contains(got, "answer to wait"+x) {
			t.Fatal("the others did not go on", got)
		}
	}
	// The page gets them back, the last one first, with one that cannot be read named and kept.
	put(t, db.chatFile("papers/"+paperSHA+"/chat-bad"), "{")
	later := time.Now().Add(time.Second) // files written at once can have the same time
	os.Chtimes(db.chatFile("papers/"+paperSHA+"/chat-bad"), later, later)
	b, _ := json.Marshal(do(Request{})["chats"])
	var chats []struct {
		ID, Broken string
		Told       map[string]string
		Messages   []message
	}
	json.Unmarshal(b, &chats)
	if len(chats) != 4 || chats[0].ID != "bad" || chats[0].Broken == "" || chats[3].ID != "b" || chats[3].Messages[1].Note != "중지했습니다" || chats[1].Messages[0].Passage != "the passage" {
		t.Fatal(string(b))
	}
	if x := ask(all, "bad", "x"); !strings.Contains(x, "읽지 못했습니다") || strings.Contains(string(b), "told") {
		t.Fatal(x)
	}
	do(Request{Op: "delete", ID: "bad"})
	do(Request{Op: "delete", ID: "a"})
	if x := do(Request{})["chats"]; len(fmt.Sprint(x)) == 0 || strings.Contains(fmt.Sprint(x), "waita") {
		t.Fatal(x)
	}
	// A question by its passage is not among the conversations of the tool until it becomes one, and goes after a week.
	temp := func(id, text string) string {
		body, _ := json.Marshal(Obj{"paper": paperSHA, "chat": id, "temp": true, "name": "a.pdf", "tool": "claude", "effort": "low", "text": text, "date": "2026-12-30", "passage": "mark", "page": 1, "nth": 2})
		w := httptest.NewRecorder()
		a.ask(w, httptest.NewRequest("POST", "/", bytes.NewReader(body)))
		return w.Body.String()
	}
	for _, id := range []string{"t1", "t2"} {
		if x := temp(id, "in short"); !strings.Contains(x, "answer to short") {
			t.Fatal(x)
		}
	}
	tool := func(name string, args Obj) string {
		b, _ := json.Marshal(args)
		text, e := readPaper(db.root, paperSHA, name, b)
		if e != nil {
			t.Fatal(e)
		}
		return text
	}
	if x := tool("read_chats", nil); !strings.Contains(x, "id c, ") || !strings.Contains(x, "- please waitb") || strings.Contains(x, "short") {
		t.Fatal(x)
	}
	do(Request{Op: "keep", ID: "t1"})
	// The card that another window still shows takes away only what is temporary.
	if _, e := a.assistant(all, Request{Op: "drop", Paper: paperSHA, ID: "t1"}); e == nil {
		t.Fatal("a kept conversation was deleted from its card")
	}
	do(Request{Op: "drop", ID: "none"})
	// Asked on in a window that did not see it move, it goes on there, and the tool knows what was said.
	if temp("t1", "once again"); !strings.Contains(read("again.args"), "s-short") {
		t.Fatal(read("again.args"))
	}
	if _, e := a.assistant(all, Request{Op: "keep", Paper: paperSHA, ID: "t1"}); e == nil {
		t.Fatal("replaced a conversation")
	}
	os.Remove(db.chatFile("papers/" + paperSHA + "/temp-t1"))
	if x := tool("read_chats", nil); !strings.Contains(x, "id t1, ") || strings.Contains(x, "id t2") {
		t.Fatal(x)
	}
	if x := tool("read_chats", Obj{"id": "t1"}); !strings.Contains(x, "“mark”") || !strings.Contains(x, "User: The question is about") || !strings.Contains(x, "Assistant: answer to short") {
		t.Fatal(x)
	}
	if x := tool("read_chats", Obj{"id": "t2"}); x != "no conversation" {
		t.Fatal(x)
	}
	// Kept while it is answered, it is moved at once, and the answer goes there, too.
	os.Remove(at("go"))
	moved := make(chan string, 1)
	go func() { moved <- temp("t3", "please waitmoved") }()
	wait("a card being answered", func() bool { return read("waitmoved.in") != "" })
	do(Request{Op: "keep", ID: "t3"})
	if _, e := os.Stat(db.chatFile("papers/" + paperSHA + "/temp-t3")); !os.IsNotExist(e) {
		t.Fatal("a kept card waits for its answer")
	}
	if _, e := a.assistant(all, Request{Op: "delete", Paper: paperSHA, ID: "t3"}); e == nil {
		t.Fatal("deleted while it was being answered")
	}
	put(t, at("go"), "")
	if x := <-moved; !strings.Contains(x, "answer to waitmoved") || !strings.Contains(tool("read_chats", Obj{"id": "t3"}), "answer to waitmoved") {
		t.Fatal(x)
	}
	do(Request{Op: "delete", ID: "t3"})
	// Kept before the engine has read what was said, it keeps that, too.
	temp("t4", "in short")
	a.Lock()
	go func() { moved <- temp("t4", "in more") }()
	wait("a question on its way", func() bool {
		a.answering.Lock()
		defer a.answering.Unlock()
		return a.answers[talkKey(paperSHA, "t4", true)] != nil
	})
	do(Request{Op: "keep", ID: "t4"})
	a.Unlock()
	<-moved
	if x := tool("read_chats", Obj{"id": "t4"}); !strings.Contains(x, "answer to short") || !strings.Contains(x, "answer to more") {
		t.Fatal(x)
	}
	do(Request{Op: "delete", ID: "t4"})
	// However long the last message is, its beginning is there.
	if x := transcript([]message{{Role: "you", Text: "short"}, {Role: "ai", Text: strings.Repeat("가", 20000)}}, 40000, 40000); !strings.HasPrefix(x, "Assistant: 가") || !strings.HasSuffix(x, "가…\n") || strings.Contains(x, "short") {
		t.Fatal(len(x))
	}
	past := time.Now().Add(-8 * 24 * time.Hour)
	for _, id := range []string{"chat-t1", "temp-t2", "temp-t2 copy", "temp-t0"} {
		key := "papers/" + paperSHA + "/" + id
		c, e := db.loadChat(key)
		check(t, e)
		if c.Saved = past.UnixMilli(); id == "temp-t0" {
			c.Saved = 0 // as versions up to 1.24 stored it
		}
		check(t, db.saveChat(key, c))
		os.Chtimes(db.chatFile(key), past, past)
	}
	a.dropOldTemps()
	if _, e := os.Stat(db.chatFile("papers/" + paperSHA + "/temp-t2 copy")); e != nil {
		t.Fatal("deleted a file of the user")
	}
	if x := fmt.Sprint(do(Request{})["chats"]); !strings.Contains(x, " t1 ") || strings.Contains(x, " t2 ") || strings.Contains(x, " t0 ") {
		t.Fatal(x)
	}

	// A page is translated without any tool and stays.
	translate := func(page int) string {
		body, _ := json.Marshal(Obj{"paper": paperSHA, "translate": true, "page": page, "tool": "claude", "effort": "low", "date": "2026-12-30"})
		w := httptest.NewRecorder()
		a.ask(w, httptest.NewRequest("POST", "/", bytes.NewReader(body)))
		return w.Body.String()
	}
	if x := translate(3); !strings.Contains(x, "error") {
		t.Fatal(x)
	}
	if x := translate(2); !strings.Contains(x, `"t":"done"`) || do(Request{})["translated"].(map[int]string)[2] == "" {
		t.Fatal(x)
	}
	if args := read("---.args"); strings.Contains(args, "mcp-config\n/") || strings.Contains(args, "allowedTools") || !strings.Contains(args, "--strict-mcp-config") || !strings.Contains(args, "--effort\nlow") || !strings.Contains(args, "--system-prompt\n") || strings.Contains(read("a.args"), "--system-prompt") {
		t.Fatal(args)
	}
	if in := read("---.in"); !strings.Contains(in, "--- the page ---\ntwo\n") || !strings.Contains(in, "not to be translated ---\none\n") || strings.Contains(in, "remember this") {
		t.Fatal(in)
	}

	// A sentence about a long page is not its translation.
	do(Request{Op: "text", Pages: []string{"one", strings.Repeat("many words ", 200)}})
	if x := translate(2); !strings.Contains(x, "너무 짧아") || !strings.Contains(do(Request{})["translated"].(map[int]string)[2], "(p. 1)") {
		t.Fatal(x)
	}

	// A passage is translated with its page around it, and stays beside the pages.
	passage, _ := json.Marshal(Obj{"paper": paperSHA, "translate": true, "page": 2, "passage": "many words", "tool": "claude", "effort": "low", "date": "2026-12-30"})
	w := httptest.NewRecorder()
	a.ask(w, httptest.NewRequest("POST", "/", bytes.NewReader(passage)))
	sent := read("words.in")
	if x := w.Body.String(); !strings.Contains(x, `"t":"done"`) || do(Request{})["passages"].(map[string]string)["2 many words"] == "" || !strings.Contains(do(Request{})["translated"].(map[int]string)[2], "(p. 1)") {
		t.Fatal(x)
	}
	if !strings.Contains(sent, "a passage of page 2") || !strings.Contains(sent, "--- the passage ---\nmany words") || !strings.Contains(sent, "not to be translated ---\nmany words many") {
		t.Fatal(sent)
	}

	if no := "번역을 제공할 수 없습니다."; !declined("a short page", strings.Repeat("옮긴 글 ", 50), no) || declined(strings.Repeat("0.1 ", 100), "", "*그림 1. 정확도.*") {
		t.Fatal("what counts as declined")
	}

	// When the file leaves the journal its words go, too, and a translation on its way does not come back.
	do(Request{Op: "text", Pages: []string{"one", "please waitpage"}})
	os.Remove(at("go"))
	late := make(chan string, 1)
	go func() { late <- translate(2) }()
	wait("a translation on its way", func() bool { return strings.Count(read("---.in"), "waitpage") > 0 })
	db.Lock()
	old := db.s
	db.s.Entries = nil
	db.sweep(old)
	db.Unlock()
	if _, e := a.assistant(all, Request{Op: "text", Paper: paperSHA, Pages: []string{"one"}}); e == nil {
		t.Fatal("the words of a deleted paper came back")
	}
	put(t, at("go"), "")
	if x := <-late; !strings.Contains(x, `"t":"done"`) {
		t.Fatal(x)
	}
	for _, name := range []string{"text.json", translationFile, passageFile} {
		if _, e := os.Stat(db.path("assistant", "papers", paperSHA, name)); !os.IsNotExist(e) {
			t.Fatal("the words of a deleted paper stayed", name)
		}
	}
	db.setPersonalLock(true)
	if x := ask(all, "c", "x"); !strings.Contains(x, "잠겨") {
		t.Fatal(x)
	}
}
