package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestAskGemini(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake tool is a shell script")
	}
	bin, seen, home := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CACHE_HOME", "")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	read := func(name string) string { b, _ := os.ReadFile(filepath.Join(seen, name)); return string(b) }
	fake := func(lines string) {
		put(t, filepath.Join(bin, "agy"), "#!/bin/sh\ncase \"$*\" in *'conversations clean'*) echo \"$@\" > "+shellq(filepath.Join(seen, "clean"))+"; exit;; esac\nprintf '%s\\n' \"$@\" > "+shellq(filepath.Join(seen, "args"))+"\ncat > "+shellq(filepath.Join(seen, "in"))+"\nrm -rf "+shellq(filepath.Join(seen, "dir"))+"\ncp -R \"${1#--gemini_dir=}\" "+shellq(filepath.Join(seen, "dir"))+"\n"+lines)
		os.Chmod(filepath.Join(bin, "agy"), 0700)
	}
	const begin = `echo '{"event":"init","conversation_id":"c-1","init":{"agent":"dayfolio","tools":["run_command"]}}'` + "\n"
	const end = `echo '{"event":"result","result":{"conversation_id":"c-1","status":"SUCCESS","response":"x"}}'` + "\n"
	step := func(rest string) string {
		return `echo '{"event":"step_update","step_update":{"conversation_id":"c-1",` + rest + `}}'` + "\n"
	}
	db, e := openStore(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	p := db.p
	p.Folders = []Folder{{ID: "f1", Name: "demo", Path: t.TempDir()}}
	db.preferences(p)
	db.setPersonalLock(false)
	a := &App{Store: db, stopping: make(chan struct{})}
	do := func(v Obj) string {
		v["tool"], v["date"] = "gemini", "2026-12-31"
		body, _ := json.Marshal(v)
		w := httptest.NewRecorder()
		a.ask(w, httptest.NewRequest("POST", "/", strings.NewReader(string(body))))
		out, _ := io.ReadAll(w.Body)
		return string(out)
	}
	ask := func(model, text string) string {
		return do(Obj{"folder": "f1", "model": model, "effort": "xhigh", "text": text})
	}
	a.assistant(context.Background(), Request{Op: "consent"})
	fake(begin +
		step(`"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"읽"`) +
		step(`"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"겠습니다"`) +
		step(`"step_index":2,"state":"ACTIVE","step_type":"tool","tool_info":{"name":"mcp_dayfolio_read_file","parameters":{"path":"a.py"}}`) +
		step(`"step_index":2,"state":"DONE","step_type":"tool","tool_info":{"name":"mcp_dayfolio_read_file","parameters":{"path":"a.py"}}`) +
		step(`"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"끝"`) + end)
	if out := ask("neon", "--dangerous \"$(x)\"\n둘째 줄"); !strings.Contains(out, `"text":"읽겠습니다\n\n끝","steps":["read_file a.py"]`) {
		t.Fatal(out)
	}
	// One message on one line, and never among the arguments.
	var sent struct{ Message struct{ Content string } }
	if json.Unmarshal([]byte(read("in")), &sent) != nil || strings.Count(read("in"), "\n") != 1 || !strings.Contains(sent.Message.Content, "--dangerous \"$(x)\"\n둘째 줄") || strings.Contains(read("args"), "dangerous") {
		t.Fatal(read("in"), read("args"))
	}
	// What keeps it from the rest of the computer.
	value := func(name string) string {
		_, rest, _ := strings.Cut(read("args"), name)
		line, _, _ := strings.Cut(rest, "\n")
		return line
	}
	dir := value("--gemini_dir=")
	file := func(name string) string { return read("dir/" + name) }
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(dir), "*")); dir == "" || len(left) != 0 {
		t.Fatal(dir, left)
	}
	if data := value("--app_data_dir="); filepath.IsAbs(data) || filepath.Join(dir, data) != filepath.Join(home, ".gemini", "antigravity-cli") {
		t.Fatal(data)
	}
	if !strings.Contains(read("args"), "--agent\ndayfolio\n--model\nGemini Neon (XHigh)\n") || !strings.Contains(file("config/agents/dayfolio.md"), "\ntools: []\n") {
		t.Fatal(read("args"))
	}
	var rules struct {
		Permissions struct{ Allow, Deny []string }
	}
	json.Unmarshal([]byte(file("settings.json")), &rules)
	if strings.Join(rules.Permissions.Allow, " ") != "mcp(dayfolio/*)" || strings.Join(rules.Permissions.Deny, " ") != "command(*) write_file(*) read_file(*) read_url(*) execute_url(*)" || !strings.Contains(read("args"), "--settings\n"+filepath.Join(dir, "settings.json")) {
		t.Fatal(rules)
	}
	if s := file("config/mcp_config.json"); !strings.Contains(s, `"--folder","f1"`) || !strings.Contains(s, `"read_file":{"eager":true}`) {
		t.Fatal(s)
	}
	fake(begin + end)
	ask("carbon", "more")
	if !strings.Contains(read("args"), "--conversation\nc-1\n") {
		t.Fatal(read("args"))
	}
	// Without the app's agent, or with a tool that it must not have, it is ended at once.
	for what, lines := range map[string]string{
		"run_command": begin + step(`"step_index":1,"state":"ACTIVE","step_type":"tool","tool_info":{"name":"run_command"}`),
		"other":       `echo '{"event":"init","conversation_id":"c-1","init":{"agent":"other"}}'` + "\n",
	} {
		fake(lines + "sleep 30\n" + end)
		if out := ask("neon", "x"); !strings.Contains(out, "기능("+what+")") {
			t.Fatal(out)
		}
	}
	for said, want := range map[string]string{
		"authentication failed or timed out":           "agy login",
		"invalid model selection (--model x)":          "다른 모델을 고르세요",
		"You have exhausted your quota on this model.": "사용 한도",
	} {
		fake(`echo '{"event":"result","result":{"conversation_id":"","status":"ERROR","error":"` + said + `"}}'; exit 1` + "\n")
		if out := ask("neon", "x"); !strings.Contains(out, want) {
			t.Fatal(said, out)
		}
		// Nothing says that the conversation is gone.
		fake(begin + end)
		if ask("neon", "again"); !strings.Contains(read("args"), "--conversation\nc-1\n") {
			t.Fatal(read("args"))
		}
	}
	if out := do(Obj{"folder": "f1", "effort": "low", "text": "without a model"}); !strings.Contains(out, "요청 내용") {
		t.Fatal(out)
	}
	// A translation has no tools and does not stay in agy.
	db.s.Entries["2026-12-30"] = Entry{Files: []File{{ID: "f", Name: "a.pdf", SHA: paperSHA + strings.Repeat("0", 52), Kind: "reference"}}}
	a.assistant(context.Background(), Request{Paper: paperSHA, Op: "consent"})
	a.assistant(context.Background(), Request{Paper: paperSHA, Op: "text", Pages: []string{"one"}})
	fake(begin + step(`"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"하나"`) + end)
	if out := do(Obj{"paper": paperSHA, "model": "helium", "effort": "low", "translate": true, "page": 1}); !strings.Contains(out, `"text":"하나"`) {
		t.Fatal(out)
	}
	if file("config/mcp_config.json") != `{"mcpServers":{}}` || !strings.Contains(read("clean"), "conversations clean --yes c-1") {
		t.Fatal(file("config/mcp_config.json"), read("clean"))
	}
	// Terms from before Gemini do not name Google. With another tool there, Gemini answers only when it was chosen.
	atom(db.path("assistant", "consent"), []byte("Dayfolio\n"))
	t.Setenv("PATH", bin)
	if toolPath("claude")+toolPath("codex") == "" && db.agreed("consent") {
		t.Fatal("asked Google on the old terms")
	}
	put(t, filepath.Join(bin, "claude"), "")
	os.Chmod(filepath.Join(bin, "claude"), 0700)
	if !db.agreed("consent") {
		t.Fatal("asked again although Claude Code is there")
	}
}
