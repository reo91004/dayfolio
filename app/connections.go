package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

func expandHome(s string) string {
	if s == "~" || strings.HasPrefix(s, "~/") {
		if h, e := os.UserHomeDir(); e == nil {
			return filepath.Join(h, strings.TrimPrefix(strings.TrimPrefix(s, "~"), "/"))
		}
	}
	return s
}

var remoteHost = regexp.MustCompile(`^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)
var remoteFolder = regexp.MustCompile(`^[a-zA-Z0-9_./][a-zA-Z0-9_./-]*$`)
var ctrl = regexp.MustCompile(`[[:cntrl:]]`)

func shellq(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }
func remotePath(s string) (string, error) {
	if s == "" || len(s) > 2048 || ctrl.MatchString(s) {
		return "", errors.New("서버 경로를 확인해 주세요")
	}
	if strings.HasPrefix(s, "~/") {
		return "\"$HOME\"/" + shellq(s[2:]), nil
	}
	return shellq(s), nil
}

var sshArgs = []string{"-oBatchMode=yes", "-oConnectTimeout=10", "-oStrictHostKeyChecking=yes", "-oClearAllForwardings=yes", "-oForwardAgent=no"}

func sshCmd(ctx context.Context, host, script string, opts ...string) (*exec.Cmd, error) {
	if !remoteHost.MatchString(host) {
		return nil, errors.New("SSH 서버 이름 또는 user@host 형식으로 입력하세요")
	}
	args := append(append([]string{"-T"}, sshArgs...), opts...)
	cmd := exec.CommandContext(ctx, "ssh", append(args, "--", host, script)...)
	hideWindow(cmd)
	return cmd, nil
}
func runCmd(c *exec.Cmd, max int64) ([]byte, error) {
	var errlog bytes.Buffer
	c.Stderr = &errlog
	out, e := c.StdoutPipe()
	if e != nil {
		return nil, e
	}
	if e = c.Start(); e != nil {
		return nil, e
	}
	b, e := io.ReadAll(io.LimitReader(out, max+1))
	if int64(len(b)) > max {
		c.Process.Kill()
		c.Wait()
		return nil, errors.New("가져올 파일이 너무 큽니다")
	}
	ec := c.Wait()
	if e != nil {
		return nil, e
	}
	if ec != nil {
		msg := strings.TrimSpace(errlog.String())
		if len(msg) > 600 {
			msg = msg[:600]
		}
		return nil, fmt.Errorf("실행 실패 (%v) %s", ec, msg)
	}
	return b, nil
}
func uploadBackup(host, folder, f string) error {
	if !remoteHost.MatchString(host) || !remoteFolder.MatchString(folder) {
		return errors.New("SSH 서버 이름과 서버의 기존 폴더 경로를 확인하세요. 영문, 숫자, / . _ - 사용 가능")
	}
	if ctrl.MatchString(f) || strings.ContainsAny(f, "\"*?[]") {
		return errors.New("백업 폴더에 특수문자가 있습니다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	c := exec.CommandContext(ctx, "sftp", append([]string{"-b", "-"}, append(sshArgs, "--", host)...)...)
	hideWindow(c)
	dst := path.Join(folder, filepath.Base(f))
	c.Stdin = strings.NewReader(fmt.Sprintf("put \"%s\" \"%s.part\"\nrename \"%s.part\" \"%s\"\n", filepath.ToSlash(f), dst, dst, dst))
	_, e := runCmd(c, 1<<20)
	return e
}
func gitLog(d, repo, host string, remote bool) (string, error) {
	start, e := time.ParseInLocation("2006-01-02", d, time.Local)
	if e != nil {
		return "", e
	}
	end := start.AddDate(0, 0, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	args := []string{"log", "-n", "250", "--no-show-signature", "--since=@" + strconv.FormatInt(start.Unix(), 10), "--until=@" + strconv.FormatInt(end.Unix()-1, 10), "--pretty=format:%h %s  ·  %an"}
	var cmd *exec.Cmd
	if remote {
		p, e := remotePath(repo)
		if e != nil {
			return "", e
		}
		q := []string{}
		for _, x := range args {
			q = append(q, shellq(x))
		}
		cmd, e = sshCmd(ctx, host, "git --no-pager -C "+p+" "+strings.Join(q, " "))
		if e != nil {
			return "", e
		}
	} else {
		repo = expandHome(repo)
		if !filepath.IsAbs(repo) {
			return "", errors.New("로컬 저장소의 전체 경로를 입력하세요")
		}
		cmd = exec.CommandContext(ctx, "git", append([]string{"--no-pager", "-C", repo}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_NO_LAZY_FETCH=1", "GIT_TERMINAL_PROMPT=0")
		hideWindow(cmd)
	}
	b, e := runCmd(cmd, 2<<20)
	return strings.TrimSpace(string(b)), e
}
func remoteRead(host, name string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	p, e := remotePath(name)
	if e != nil {
		return nil, e
	}
	cmd, e := sshCmd(ctx, host, "test -f "+p+" && head -c 134217729 < "+p)
	if e != nil {
		return nil, e
	}
	return runCmd(cmd, 128<<20)
}

var notionID = regexp.MustCompile(`(?i)[a-f0-9]{8}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{12}$`)

func pageID(s string) string {
	s = strings.TrimSpace(s)
	if u, e := url.Parse(s); e == nil {
		s = strings.TrimSuffix(u.Path, "/")
	}
	return strings.ReplaceAll(notionID.FindString(s), "-", "")
}

var notionRoot = "https://api.notion.com/v1"

func notion(token, page, title, content string, write bool) (Obj, error) {
	p := pageID(page)
	if p == "" {
		return nil, errors.New("Notion 페이지 링크나 32자리 ID를 확인해 주세요")
	}
	if token == "" {
		return nil, errors.New("Notion 연결 토큰을 입력하세요")
	}
	method := "GET"
	dest := notionRoot + "/pages/" + p + "/markdown"
	var body []byte
	if write {
		if strings.TrimSpace(title) == "" || strings.TrimSpace(content) == "" {
			return nil, errors.New("제목과 내용이 필요합니다")
		}
		method = "POST"
		dest = notionRoot + "/pages"
		body, _ = json.Marshal(Obj{"parent": Obj{"type": "page_id", "page_id": p}, "properties": Obj{"title": Obj{"type": "title", "title": []Obj{{"type": "text", "text": Obj{"content": title}}}}}, "markdown": content, "notifications": Obj{"mode": "silent"}})
		if len(body) > 490000 {
			return nil, errors.New("내용이 너무 깁니다. 기간을 줄여주세요")
		}
	}
	req, e := http.NewRequest(method, dest, bytes.NewReader(body))
	if e != nil {
		return nil, e
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Notion-Version", "2026-12-01")
	req.Header.Set("Authorization", "Bearer "+token)
	c := http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := c.Do(req)
	if e != nil {
		return nil, e
	}
	defer res.Body.Close()
	var v struct {
		Markdown, URL, Message string
		Truncated              bool
	}
	if e = json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&v); e != nil {
		return nil, fmt.Errorf("Notion 응답 오류 (%d)", res.StatusCode)
	}
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("Notion %d · %s", res.StatusCode, v.Message)
	}
	if write && v.URL == "" {
		return nil, errors.New("생성 결과를 확인할 수 없습니다. 재시도 전 Notion을 확인하세요")
	}
	if !write {
		v.URL = notionAddress(p)
	}
	return Obj{"text": v.Markdown, "url": v.URL, "truncated": v.Truncated}, nil
}

// Pull one day only. Reading the server never changes the server's files.
func serverDrafts(host, date string) ([]Suggestion, error) {
	if !validDate(date) {
		return nil, errors.New("날짜를 확인해 주세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	p := "\"$HOME/.local/share/dayfolio/" + date + ".jsonl\""
	cmd, e := sshCmd(ctx, host, "if test -f "+p+"; then head -c 16777217 < "+p+"; fi")
	if e != nil {
		return nil, e
	}
	data, e := runCmd(cmd, 16<<20)
	if e != nil {
		return nil, e
	}
	result := []Suggestion{}
	for _, line := range bytes.Split(data, []byte("\n")) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var s Suggestion
		if len(line) > 131072 || json.Unmarshal(line, &s) != nil || len(s.ID) != 32 || !ident.MatchString(s.ID) || s.Date != date || strings.TrimSpace(s.Text) == "" {
			return nil, errors.New("서버의 초안 파일에 잘못된 항목이 있습니다")
		}
		s.ID = "remote-" + s.ID
		s.Source = strings.TrimSpace(host + " · " + s.Source)
		result = append(result, s)
	}
	return result, nil
}
func (db *Store) collect(rows []Suggestion) (int, error) {
	added := 0
	seen := map[string]bool{}
	for _, k := range db.s.Accepted {
		seen[k] = true
	}
	for _, s := range rows {
		if seen[s.ID] {
			continue
		}
		if _, e := os.Stat(db.path("dismissed", s.ID)); e == nil {
			continue
		}
		dst := db.path("inbox", s.ID+".json")
		if _, e := os.Stat(dst); e == nil {
			continue
		}
		b, _ := json.Marshal(s)
		if err := atom(dst, b); err != nil {
			return added, err
		}
		added++
		db.changed()
	}
	return added, nil
}

// hasNotion is called with the Store lock held. a.token holds only the one from the environment.
func (db *Store) hasNotion() bool {
	l, ok := db.linked("notion")
	return db.token != "" || ok && !l.Expired
}

func (db *Store) setNotionToken(ctx context.Context, token string, forget bool) error {
	if !forget {
		return db.pasted("notion", strings.TrimSpace(token))
	}
	_, e := db.unlink(ctx, "notion")
	db.Lock()
	db.token = ""
	db.Unlock()
	return e
}

// notionRequest uses the signed-in account, or else a token with Notion's REST API.
func (db *Store) notionRequest(ctx context.Context, v Request) (Obj, error) {
	if token := strings.TrimSpace(v.Token); token != "" {
		// Only a token that works replaces the stored one.
		out, e := notion(token, v.Page, v.Title, v.Text, v.Write)
		if e == nil {
			e = db.pasted("notion", token)
		}
		return out, e
	}
	if l, ok := db.linked("notion"); ok && l.Method == "oauth" {
		return db.notionPage(ctx, v.Page, v.Title, v.Text, v.Write)
	}
	token, e := db.access(ctx, "notion", "")
	if e != nil {
		return nil, e
	}
	if token == "" {
		db.Lock()
		token = db.token
		db.Unlock()
	}
	return notion(token, v.Page, v.Title, v.Text, v.Write)
}

func (db *Store) connectAPI(ctx context.Context, key string, v Request) (Obj, error) {
	switch key {
	case "notion":
		return db.notionRequest(ctx, v)
	case "notion-search":
		return db.notionSearch(ctx, v.Text)
	case "notion-sync":
		switch v.Op {
		case "on":
			if e := db.notionOn(ctx); e != nil {
				return nil, e
			}
			// The window does not wait for the first exchange.
			go db.notionNow(context.Background())
		case "off":
			db.Lock()
			e := db.notionOff()
			db.Unlock()
			if e != nil {
				return nil, e
			}
		case "now":
			go db.notionNow(context.Background())
		case "look":
			db.notionLook()
		}
		db.Lock()
		defer db.Unlock()
		return Obj{"mirror": db.notionInfo()}, nil
	case "slack-channels":
		return db.slackChannels(ctx)
	case "tools":
		return agentTools(ctx, v.Op, v.Where, otherHome(db.root), v.Write)
	case "connect":
		if e := db.connect(ctx, v.Where); e != nil {
			return nil, e
		}
	case "disconnect":
		if v.Where == "slack" {
			info, e := db.configureSlack(Request{Forget: true})
			if e != nil {
				return nil, e
			}
			return Obj{"links": db.linkInfo(), "revoked": info["revoked"]}, nil
		}
		if v.Where == "google" {
			db.Lock()
			syncing := db.journal.Where == "google"
			db.Unlock()
			if syncing {
				if e := db.pauseSync(); e != nil {
					return nil, e
				}
			}
			revoked, e := db.unlink(ctx, "google")
			if e != nil {
				return nil, e
			}
			return Obj{"links": db.linkInfo(), "revoked": revoked}, nil
		}
		revoked, e := db.unlink(ctx, "notion")
		if e != nil {
			return nil, e
		}
		db.Lock()
		if db.mirror.On {
			e = db.notionOff()
		}
		db.token = ""
		db.Unlock()
		if e != nil {
			return nil, e
		}
		return Obj{"links": db.linkInfo(), "revoked": revoked}, nil
	case "notion-pick":
		db.refreshMu.Lock()
		defer db.refreshMu.Unlock()
		if l, ok := db.linked("notion"); ok {
			l.Page, l.PageTitle = v.Page, v.Title
			if e := db.setLink("notion", &l); e != nil {
				return nil, e
			}
		}
		db.Lock()
		defer db.Unlock()
		p := db.p
		p.Notion = v.Page
		if e := db.preferences(p); e != nil {
			return nil, e
		}
		return Obj{"settings": db.p, "links": db.linkInfo(), "mirror": db.notionInfo()}, nil
	}
	return Obj{"links": db.linkInfo()}, nil
}

var systemToolDirs = []string{"/opt/homebrew/bin", "/usr/local/bin"}

// An app started from the desktop does not get the shell's PATH.
func toolDirs() []string {
	home, _ := os.UserHomeDir()
	dirs := filepath.SplitList(os.Getenv("PATH"))
	for _, d := range []string{".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin"} {
		dirs = append(dirs, filepath.Join(home, d))
	}
	nvm, _ := filepath.Glob(filepath.Join(home, ".nvm", "versions", "node", "*", "bin"))
	slices.Reverse(nvm)
	dirs = append(dirs, nvm...)
	if runtime.GOOS == "windows" {
		return append(dirs, filepath.Join(os.Getenv("APPDATA"), "npm"), filepath.Join(os.Getenv("LOCALAPPDATA"), "agy", "bin"))
	}
	return append(dirs, systemToolDirs...)
}

func findTool(name string) string {
	for _, d := range toolDirs() {
		if !filepath.IsAbs(d) {
			continue
		}
		if p, e := exec.LookPath(filepath.Join(d, name)); e == nil {
			return p
		}
	}
	return ""
}

func runTool(ctx context.Context, path string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir, _ = os.UserHomeDir()
	cmd.Env = toolEnv(path)
	cmd.WaitDelay = 5 * time.Second
	hideWindow(cmd)
	out, e := cmd.CombinedOutput()
	if e != nil {
		return string(out), fmt.Errorf("실행 실패 (%v) %.600s", e, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

// toolEnv leaves this app's tokens out. Tools installed with npm start through "env node", which needs
// the same folders.
func toolEnv(path string) []string {
	env := slices.DeleteFunc(os.Environ(), func(s string) bool {
		return strings.HasPrefix(s, "NOTION_TOKEN=") || strings.HasPrefix(s, "DAYFOLIO_SLACK_TOKEN=")
	})
	return append(env, "PATH="+strings.Join(append([]string{filepath.Dir(path)}, toolDirs()...), string(os.PathListSeparator)))
}

var engineExecutable = os.Executable

// otherHome is the journal folder when it is not the usual one. The tools start this program without
// its environment, so they have to be told.
func otherHome(root string) string {
	if os.Getenv("DAYFOLIO_HOME") == "" {
		return ""
	}
	return root
}

// agentTools registers this program's MCP server with Claude Code or Codex using their own command,
// so their settings files are never edited here.
func agentTools(ctx context.Context, op, which, home string, read bool) (Obj, error) {
	exe, e := engineExecutable()
	if e != nil {
		return nil, e
	}
	if op == "add" || op == "remove" {
		if which != "claude" && which != "codex" {
			return nil, errors.New("잘못된 요청입니다")
		}
		path := findTool(which)
		if path == "" {
			return nil, errors.New("명령을 찾지 못했습니다. 아래 명령을 복사해 터미널에서 실행하세요")
		}
		remove := []string{"mcp", "remove", "dayfolio"}
		add := []string{"mcp", "add", "dayfolio", "--", exe, "mcp"}
		if which == "claude" {
			remove = []string{"mcp", "remove", "--scope", "user", "dayfolio"}
			add = []string{"mcp", "add", "--transport", "stdio", "--scope", "user", "dayfolio", "--", exe, "mcp"}
		}
		if home != "" {
			add = append(add, "--home", home)
		}
		if read {
			add = append(add, "--read")
		}
		if op == "remove" {
			if _, e = runTool(ctx, path, remove...); e != nil {
				return nil, e
			}
		} else {
			// macOS runs a downloaded app from a temporary place until it is moved.
			if strings.Contains(exe, "/AppTranslocation/") || strings.HasPrefix(exe, "/Volumes/") {
				return nil, errors.New("Dayfolio를 Applications 폴더로 옮겨 다시 연 뒤 연결하세요")
			}
			// Adding over an existing entry fails, so an old one goes first. There may be none.
			runTool(ctx, path, remove...)
			if _, e = runTool(ctx, path, add...); e != nil {
				return nil, e
			}
		}
	}
	// agy only answers questions.
	result := Obj{"gemini": Obj{"found": toolPath("gemini") != ""}}
	for _, name := range []string{"claude", "codex"} {
		state := Obj{"found": false}
		if path := findTool(name); path != "" {
			out, e := runTool(ctx, path, "mcp", "get", "dayfolio")
			state = Obj{"found": true, "added": e == nil, "current": e == nil && strings.Contains(out, exe) && strings.Contains(out, home), "read": e == nil && strings.Contains(out, "--read")}
		}
		result[name] = state
	}
	return result, nil
}
