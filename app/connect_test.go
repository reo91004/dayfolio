package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

var vault = struct {
	sync.Mutex
	m map[string]string
}{m: map[string]string{}}

// Tests keep tokens in memory. secrets_darwin_test.go exercises the Keychain itself.
func TestMain(m *testing.M) {
	secretSave = func(root, name, value string) (bool, error) {
		vault.Lock()
		defer vault.Unlock()
		vault.m[root+"/"+name] = value
		return false, nil
	}
	secretLoad = func(root, name string) (string, error) {
		vault.Lock()
		defer vault.Unlock()
		if v, ok := vault.m[root+"/"+name]; ok {
			return v, nil
		}
		return "", errors.New("missing")
	}
	secretDelete = func(root, name string) error {
		vault.Lock()
		defer vault.Unlock()
		delete(vault.m, root+"/"+name)
		return nil
	}
	openURL = func(string) error { return nil }
	passwordRounds = 1000
	os.Exit(m.Run())
}

// fakeService plays Notion (registration, token, hosted MCP) and Slack's Web API.
type fakeService struct {
	sync.Mutex
	t                         *testing.T
	generation, refreshes     int
	challenge                 string
	dead                      bool
	revoked, calls, refreshIn []string
	// tool answers the Notion tools that notionsync_test.go stores pages for.
	tool func(name string, args Obj) (string, error)
}

func (f *fakeService) tokens() (string, string) {
	return fmt.Sprintf("secret-access-%d", f.generation), fmt.Sprintf("secret-refresh-%d", f.generation)
}

func (f *fakeService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.Lock()
	defer f.Unlock()
	f.calls = append(f.calls, r.URL.Path)
	bearer := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	switch r.URL.Path {
	case "/register":
		json.NewEncoder(w).Encode(Obj{"client_id": "fake-client"})
	case "/token", "/api/oauth.v2.access":
		r.ParseForm()
		slack := r.URL.Path != "/token"
		if r.PostForm.Get("token") != "" { // Notion revocation
			f.revoked = append(f.revoked, r.PostForm.Get("token"))
			return
		}
		if !slack && r.PostForm.Get("resource") != notionAuth+"/mcp" {
			f.t.Error("missing resource")
		}
		if r.PostForm.Get("client_secret") != "" {
			f.t.Error("a desktop app has no client secret")
		}
		if r.PostForm.Get("grant_type") == "refresh_token" {
			_, current := f.tokens()
			f.refreshIn = append(f.refreshIn, r.PostForm.Get("refresh_token"))
			if f.dead || r.PostForm.Get("refresh_token") != current {
				if slack {
					json.NewEncoder(w).Encode(Obj{"ok": false, "error": "invalid_refresh_token"})
				} else {
					w.WriteHeader(400)
					json.NewEncoder(w).Encode(Obj{"error": "invalid_grant"})
				}
				return
			}
			f.refreshes++
		} else {
			sum := sha256.Sum256([]byte(r.PostForm.Get("code_verifier")))
			if r.PostForm.Get("code") != "good-code" || base64.RawURLEncoding.EncodeToString(sum[:]) != f.challenge {
				f.t.Error("bad code exchange", r.PostForm)
			}
		}
		f.generation++
		access, refresh := f.tokens()
		out := Obj{"access_token": access, "refresh_token": refresh, "expires_in": 28800}
		if slack {
			out = Obj{"ok": true, "authed_user": out, "team": Obj{"name": "연구실"}}
		} else {
			out["workspace_name"] = "내 워크스페이스"
		}
		json.NewEncoder(w).Encode(out)
	case "/mcp":
		if access, _ := f.tokens(); bearer != access {
			w.WriteHeader(401)
			return
		}
		var msg struct {
			ID     any
			Method string
			Params struct {
				Name      string
				Arguments Obj
			}
		}
		json.NewDecoder(r.Body).Decode(&msg)
		if msg.Method == "initialize" {
			w.Header().Set("Mcp-Session-Id", "session-1")
			json.NewEncoder(w).Encode(Obj{"jsonrpc": "2.0", "id": msg.ID, "result": Obj{}})
			return
		}
		if r.Header.Get("Mcp-Session-Id") != "session-1" {
			f.t.Error("session id not echoed")
		}
		if msg.ID == nil {
			w.WriteHeader(202)
			return
		}
		page := "https://www.notion.so/" + strings.Repeat("a", 32)
		text := map[string]any{
			"notion-search":       Obj{"results": []Obj{{"title": "연구 노트", "url": page}}},
			"notion-fetch":        Obj{"url": page, "text": "<page url=\"x\">\n<properties>{}</properties>\n<content>\n# 본문\n</content>\n</page>"},
			"notion-create-pages": Obj{"pages": []Obj{{"url": page}}},
		}[msg.Params.Name]
		inner, _ := json.Marshal(text)
		out, failed := string(inner), false
		if f.tool != nil {
			var e error
			out, e = f.tool(msg.Params.Name, msg.Params.Arguments)
			if e == errLost {
				w.WriteHeader(502)
				return
			}
			if e != nil {
				out, failed = e.Error(), true
			}
		}
		data, _ := json.Marshal(Obj{"jsonrpc": "2.0", "id": msg.ID, "result": Obj{"isError": failed, "content": []Obj{{"type": "text", "text": out}}}})
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\n\nevent: message\ndata: %s\n\n", data)
	case "/api/conversations.list":
		r.ParseForm()
		if access, _ := f.tokens(); bearer != access && bearer != "xoxb-pasted" {
			f.t.Error("wrong token")
		}
		if r.PostForm.Get("cursor") == "" {
			json.NewEncoder(w).Encode(Obj{"ok": true, "channels": []Obj{{"id": "C0000000002", "name": "z-meeting", "is_member": true}, {"id": "C0000000003", "name": "not-joined"}}, "response_metadata": Obj{"next_cursor": "two"}})
		} else {
			json.NewEncoder(w).Encode(Obj{"ok": true, "channels": []Obj{{"id": "G0000000001", "name": "a-lab", "is_member": true}, {"id": "C0000000004", "name": "old", "is_member": true, "is_archived": true}}})
		}
	case "/api/auth.revoke":
		f.revoked = append(f.revoked, bearer)
		json.NewEncoder(w).Encode(Obj{"ok": true})
	default:
		http.NotFound(w, r)
	}
}

func fakes(t *testing.T) (*fakeService, *Store, chan *url.URL) {
	f := &fakeService{t: t}
	srv := httptest.NewServer(f)
	oldAuth, oldSlack, oldID, oldPort, oldOpen := notionAuth, slackRoot, slackClientID, slackPort, openURL
	opened := make(chan *url.URL, 8)
	notionAuth, slackRoot, slackClientID, slackPort = srv.URL, srv.URL+"/api/", "123.456", "0"
	openURL = func(s string) error {
		u, e := url.Parse(s)
		check(t, e)
		f.Lock()
		f.challenge = u.Query().Get("code_challenge")
		f.Unlock()
		opened <- u
		return nil
	}
	t.Cleanup(func() {
		srv.Close()
		notionAuth, slackRoot, slackClientID, slackPort, openURL = oldAuth, oldSlack, oldID, oldPort, oldOpen
	})
	db := fixture(t)
	_, e := db.setPersonalLock(false)
	check(t, e)
	return f, db, opened
}

// answer is the browser coming back from the permission page.
func answer(t *testing.T, u *url.URL, params url.Values) (int, string) {
	t.Helper()
	if params.Get("state") == "" {
		params.Set("state", u.Query().Get("state"))
	}
	res, e := http.Get(u.Query().Get("redirect_uri") + "?" + params.Encode())
	if e != nil {
		return 0, e.Error()
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

func api(t *testing.T, db *Store, key string, v Request) (Obj, error) {
	body, _ := json.Marshal(v)
	return (&App{Store: db}).execute(key, httptest.NewRequest("POST", "/api/"+key, bytes.NewReader(body)))
}

func linkOf(db *Store, service string) Obj { return db.linkInfo()[service].(Obj) }

func signIn(t *testing.T, db *Store, opened chan *url.URL, service string) *url.URL {
	t.Helper()
	_, e := api(t, db, "connect", Request{Where: service})
	check(t, e)
	u := <-opened
	if status, page := answer(t, u, url.Values{"code": {"good-code"}}); status != 200 || !strings.Contains(page, "연결했습니다. Dayfolio로 돌아가세요.") {
		t.Fatal(status, page)
	}
	return u
}

func expire(db *Store, service string) {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	g := db.grants[service]
	g.Expires = time.Now().Unix()
	db.grants[service] = g
}

func TestNotionSignIn(t *testing.T) {
	f, db, opened := fakes(t)
	changes := 0
	db.changed = func() { changes++ }

	_, e := api(t, db, "connect", Request{Where: "notion"})
	check(t, e)
	u := <-opened
	q := u.Query()
	if u.Path != "/authorize" || q.Get("resource") != notionAuth+"/mcp" || q.Get("code_challenge_method") != "S256" || !strings.HasPrefix(q.Get("redirect_uri"), "http://127.0.0.1:") {
		t.Fatal(u)
	}
	// Asked again, the same page opens, so it does not matter in which tab the user agrees.
	_, e = api(t, db, "connect", Request{Where: "notion"})
	check(t, e)
	if again := <-opened; again.String() != u.String() || linkOf(db, "notion")["url"] != u.String() {
		t.Fatal(again)
	}
	if status, _ := answer(t, u, url.Values{"code": {"good-code"}, "state": {"forged"}}); status != 400 || linkOf(db, "notion")["pending"] != true {
		t.Fatal("a wrong state must be refused and leave the sign-in waiting")
	}
	_, page := answer(t, u, url.Values{"error": {"access_denied"}})
	if l := linkOf(db, "notion"); !strings.Contains(page, "연결하지 않았습니다") || l["pending"] != false || l["method"] != "" || l["error"] == "" || changes != 2 { // taken up, then ended
		t.Fatal(page, l, changes)
	}
	if status, _ := answer(t, u, url.Values{"code": {"good-code"}}); status == 200 {
		t.Fatal("state was accepted twice")
	}
	if f.generation != 0 {
		t.Fatal("token requested without consent")
	}

	signIn(t, db, opened, "notion")
	if l := linkOf(db, "notion"); l["method"] != "oauth" || l["name"] != "내 워크스페이스" || l["error"] != "" {
		t.Fatal(l)
	}
	found, e := api(t, db, "notion-search", Request{Text: "연구"})
	check(t, e)
	link := found["pages"].([]Obj)[0]["url"].(string)
	got, e := api(t, db, "notion", Request{Page: link})
	check(t, e)
	if got["text"] != "# 본문" {
		t.Fatalf("%q", got["text"])
	}
	made, e := api(t, db, "notion", Request{Page: link, Write: true, Title: "일지", Text: "내용"})
	check(t, e)
	if made["url"] != link {
		t.Fatal(made)
	}
	_, e = api(t, db, "notion-pick", Request{Page: link, Title: "연구 노트"})
	check(t, e)

	// Still connected after a restart.
	db, e = openStore(db.root)
	check(t, e)
	if l := linkOf(db, "notion"); l["method"] != "oauth" || l["pageTitle"] != "연구 노트" || db.p.Notion != link {
		t.Fatal(l)
	}
	_, e = db.notionSearch(context.Background(), "연구")
	check(t, e)

	// An expired token is renewed once however many calls arrive together.
	expire(db, "notion")
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, e := db.notionSearch(context.Background(), "연구"); e != nil {
				t.Error(e)
			}
		}()
	}
	wg.Wait()
	if f.refreshes != 1 {
		t.Fatal("refreshes", f.refreshes)
	}
	// The rotated refresh token is what a restarted app uses next.
	db, e = openStore(db.root)
	check(t, e)
	if g, e := db.stored("notion"); e != nil || g.Refresh != "secret-refresh-2" {
		t.Fatal("rotation not persisted", g, e)
	}
	// A token the service refuses early is renewed too.
	f.Lock()
	f.generation++
	f.Unlock()
	db.linkMu.Lock()
	db.grants["notion"] = grant{Access: "stale", Refresh: fmt.Sprintf("secret-refresh-%d", f.generation), Expires: time.Now().Add(time.Hour).Unix()}
	db.linkMu.Unlock()
	_, e = db.notionSearch(context.Background(), "연구")
	check(t, e)

	f.dead = true
	expire(db, "notion")
	if _, e = db.notionSearch(context.Background(), "연구"); e == nil || !strings.Contains(e.Error(), "다시 연결") {
		t.Fatal(e)
	}
	before := len(f.refreshIn)
	db.notionSearch(context.Background(), "연구")
	if _, e = secretLoad(db.root, "notion"); e == nil || linkOf(db, "notion")["expired"] != true || len(f.refreshIn) != before {
		t.Fatal("dead grant was kept or retried")
	}

	f.dead = false
	signIn(t, db, opened, "notion")
	_, refresh := f.tokens()
	out, e := api(t, db, "disconnect", Request{Where: "notion"})
	check(t, e)
	if _, e = secretLoad(db.root, "notion"); e == nil || out["revoked"] != true || len(f.revoked) != 1 || f.revoked[0] != refresh || linkOf(db, "notion")["method"] != "" {
		t.Fatal(out, f.revoked)
	}
}

func TestSlackSignInAndSecrets(t *testing.T) {
	f, db, opened := fakes(t)
	u := signIn(t, db, opened, "slack")
	q := u.Query()
	if u.Host != "slack.com" || q.Get("user_scope") != "files:write,channels:read,groups:read" || q.Get("scope") != "" || !strings.HasPrefix(q.Get("redirect_uri"), "http://localhost:") {
		t.Fatal(u)
	}
	signIn(t, db, opened, "notion") // the fake shares one token counter
	f.Lock()
	f.generation = 1
	f.Unlock()
	out, e := api(t, db, "slack-channels", Request{})
	check(t, e)
	list := out["channels"].([]Obj)
	if len(list) != 2 || list[0]["name"] != "a-lab" || list[1]["name"] != "z-meeting" {
		t.Fatal(list)
	}
	saved, e := api(t, db, "slack-save", Request{Channel: "G0000000001", Title: "a-lab", Auto: true})
	check(t, e)
	if saved["hasToken"] != true || saved["name"] != "a-lab" {
		t.Fatal(saved)
	}
	expire(db, "slack")
	_, e = api(t, db, "slack-channels", Request{})
	check(t, e)
	if g, _ := db.stored("slack"); f.refreshes != 1 || g.Refresh != "secret-refresh-2" {
		t.Fatal("slack rotation", f.refreshes, g)
	}

	// No token reaches the page, the saved files, a backup or an MCP answer.
	clean := func(where string, b []byte) {
		if bytes.Contains(b, []byte("secret-")) || bytes.Contains(b, []byte("xoxb-")) {
			t.Fatal("token in", where, string(b))
		}
	}
	for _, key := range []string{"status", "inbox"} {
		v, e := api(t, db, key, Request{})
		check(t, e)
		b, _ := json.Marshal(v)
		clean(key, b)
	}
	check(t, db.entry(sample, Entry{Work: "실험"}, ""))
	name, _, e := db.backup(t.TempDir(), "secrets")
	check(t, e)
	z, e := zip.OpenReader(name)
	check(t, e)
	defer z.Close()
	for _, file := range z.File {
		r, e := file.Open()
		check(t, e)
		b, _ := io.ReadAll(r)
		r.Close()
		clean("backup "+file.Name, b)
	}
	check(t, filepath.Walk(db.root, func(p string, info os.FileInfo, e error) error {
		if e == nil && !info.IsDir() {
			b, _ := os.ReadFile(p)
			clean(p, b)
		}
		return e
	}))
	text, e := callTool(db.root, true, nil, "read_journal", json.RawMessage(`{"date":"`+sample+`"}`))
	check(t, e)
	clean("mcp", []byte(text))

	access, _ := f.tokens()
	_, e = api(t, db, "disconnect", Request{Where: "slack"})
	check(t, e)
	if _, e = secretLoad(db.root, "slack"); e == nil || len(f.revoked) != 1 || f.revoked[0] != access || db.slack.Channel != "" {
		t.Fatal("slack not disconnected", f.revoked)
	}

	// A pasted token survives a restart and is not revoked, since it may be used elsewhere.
	_, e = api(t, db, "slack-save", Request{Token: "xoxb-pasted"})
	check(t, e)
	db, e = openStore(db.root)
	check(t, e)
	_, e = db.slackChannels(context.Background())
	check(t, e)
	_, e = api(t, db, "disconnect", Request{Where: "slack"})
	check(t, e)
	if len(f.revoked) != 1 {
		t.Fatal("pasted token revoked")
	}
}

func TestLockBlocksConnections(t *testing.T) {
	f, db, opened := fakes(t)
	signIn(t, db, opened, "notion")
	_, e := api(t, db, "connect", Request{Where: "slack"})
	check(t, e)
	waiting := <-opened
	_, e = db.setPersonalLock(true)
	check(t, e)
	f.Lock()
	before := len(f.calls)
	f.Unlock()
	for _, key := range []string{"connect", "notion", "notion-search", "slack-channels", "slack-send", "slack-save"} {
		if _, e = api(t, db, key, Request{Where: "notion"}); e != lockMessage {
			t.Fatal(key, "was not blocked", e)
		}
	}
	// A browser answer that arrives after locking must not finish the sign-in.
	answer(t, waiting, url.Values{"code": {"good-code"}})
	if _, e = secretLoad(db.root, "slack"); e == nil {
		t.Fatal("signed in while locked")
	}
	// Disconnecting works, without telling the service.
	out, e := api(t, db, "disconnect", Request{Where: "notion"})
	check(t, e)
	if _, e = secretLoad(db.root, "notion"); e == nil || out["revoked"] != false {
		t.Fatal("not removed")
	}
	if len(f.calls) != before {
		t.Fatal("outbound call while locked", f.calls[before:])
	}
}

func TestBrowserDoesNotOpen(t *testing.T) {
	_, db, _ := fakes(t)
	open := openURL
	openURL = func(s string) error { return errors.Join(open(s), errors.New("exit status 3")) }
	if _, e := api(t, db, "connect", Request{Where: "notion"}); e == nil || !strings.Contains(e.Error(), "주소 복사") {
		t.Fatal(e)
	}
	// The page can still be opened by hand.
	u, e := url.Parse(linkOf(db, "notion")["url"].(string))
	check(t, e)
	if _, page := answer(t, u, url.Values{"code": {"good-code"}}); !strings.Contains(page, "연결했습니다.") || linkOf(db, "notion")["method"] != "oauth" {
		t.Fatal(page)
	}
}

func TestSignInExpires(t *testing.T) {
	_, db, opened := fakes(t)
	old := signInLimit
	signInLimit = 20 * time.Millisecond
	defer func() { signInLimit = old }()
	_, e := api(t, db, "connect", Request{Where: "notion"})
	check(t, e)
	u := <-opened
	time.Sleep(200 * time.Millisecond)
	if status, _ := answer(t, u, url.Values{"code": {"good-code"}}); status == 200 || linkOf(db, "notion")["pending"] != false {
		t.Fatal("sign-in outlived its limit", status)
	}
}

func TestAgentTools(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts stand in for the tools")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	bin := filepath.Join(home, ".local", "bin") // not on PATH, as for an app started from the desktop
	check(t, os.MkdirAll(bin, 0700))
	t.Setenv("PATH", "/usr/bin:/bin")
	oldDirs, oldExe := systemToolDirs, engineExecutable
	exe := "/Applications/Day folio's.app/Contents/MacOS/Dayfolio"
	systemToolDirs, engineExecutable = nil, func() (string, error) { return exe, nil }
	defer func() { systemToolDirs, engineExecutable = oldDirs, oldExe }()
	for _, name := range []string{"claude", "codex"} {
		script := `#!/bin/sh
reg="$HOME/` + name + `.reg"
printf '%s\n' "$*" >> "$HOME/` + name + `.log"
case "$2" in
get) [ -f "$reg" ] && cat "$reg" ;;
add) [ -f "$reg" ] && { echo "already exists" >&2; exit 1; }; printf '%s\n' "$@" > "$reg" ;;
remove) rm "$reg" ;;
esac
`
		check(t, os.WriteFile(filepath.Join(bin, name), []byte(script), 0700))
	}
	state := func(v Obj, name string) string {
		s := v[name].(Obj)
		return fmt.Sprint(s["found"], s["added"], s["current"], s["read"])
	}
	v, e := agentTools(context.Background(), "", "", "", false)
	check(t, e)
	if state(v, "claude") != "true false false false" {
		t.Fatal(v)
	}
	for _, name := range []string{"claude", "codex"} {
		v, e = agentTools(context.Background(), "add", name, "/other home", name == "claude")
		check(t, e)
		v, e = agentTools(context.Background(), "add", name, "/other home", name == "claude") // connecting again replaces
		check(t, e)
	}
	if state(v, "claude") != "true true true true" || state(v, "codex") != "true true true false" {
		t.Fatal(v)
	}
	log, _ := os.ReadFile(filepath.Join(home, "claude.log"))
	if !strings.Contains(string(log), "mcp add --transport stdio --scope user dayfolio -- "+exe+" mcp --home /other home --read\n") {
		t.Fatal(string(log))
	}
	log, _ = os.ReadFile(filepath.Join(home, "codex.log"))
	if !strings.Contains(string(log), "mcp add dayfolio -- "+exe+" mcp --home /other home\n") {
		t.Fatal(string(log))
	}
	v, e = agentTools(context.Background(), "remove", "codex", "", false)
	check(t, e)
	if state(v, "codex") != "true false false false" {
		t.Fatal(v)
	}
	exe = "/private/var/folders/x/AppTranslocation/1/d/Dayfolio.app/Contents/MacOS/Dayfolio"
	if _, e = agentTools(context.Background(), "add", "codex", "", false); e == nil {
		t.Fatal("registered a temporary path")
	}
}
