package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed web licenses
var assets embed.FS

type App struct {
	*Store
	host, prefix string
	clients      sync.Mutex
	sessions     map[string]time.Time
	last         time.Time
	updating     sync.Mutex
	restart      chan struct{}
}

func (a *App) track(key string, remove bool) {
	a.clients.Lock()
	defer a.clients.Unlock()
	a.last = time.Now()
	if key == "" {
		return
	}
	if remove {
		delete(a.sessions, key)
	} else {
		a.sessions[key] = a.last
	}
}
func (a *App) expired() bool {
	a.clients.Lock()
	defer a.clients.Unlock()
	for key, t := range a.sessions {
		if time.Since(t) > 12*time.Hour {
			delete(a.sessions, key)
		}
	}
	return len(a.sessions) == 0 && time.Since(a.last) > 90*time.Second
}
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
	origin := r.Header.Get("Origin")
	if r.Host != a.host || !strings.HasPrefix(r.URL.Path, a.prefix) || (origin != "" && origin != "http://"+a.host) {
		http.NotFound(w, r)
		return
	}
	key := strings.TrimPrefix(r.URL.Path, a.prefix)
	if key == "ping" || key == "leave" {
		a.track(r.URL.Query().Get("tab"), key == "leave")
		w.WriteHeader(204)
		return
	}
	a.track("", false)
	if key == "file" && r.Method == "GET" {
		a.serveFile(w, r)
		return
	}
	if strings.HasPrefix(key, "api/") {
		if r.Method != "POST" || r.Header.Get("X-Dayfolio") != "1" {
			http.Error(w, "invalid request", 403)
			return
		}
		v, err := a.execute(strings.TrimPrefix(key, "api/"), r)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err != nil {
			w.WriteHeader(400)
			v = Obj{"error": err.Error()}
		}
		json.NewEncoder(w).Encode(v)
		return
	}
	if key == "" {
		key = "index.html"
	}
	if !fs.ValidPath(key) || strings.Contains(key, "/") {
		http.NotFound(w, r)
		return
	}
	dir := "web/"
	if key == "Pretendard.txt" || key == "Lucide.txt" {
		dir = "licenses/"
	}
	data, e := assets.ReadFile(dir + key)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	if key == "font.woff2" {
		w.Header().Set("Cache-Control", "private, max-age=86400")
	}
	http.ServeContent(w, r, key, time.Time{}, bytes.NewReader(data))
}
func (a *App) serveFile(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	d := q.Get("date")
	a.Lock()
	f, ok := a.find(d, q.Get("id"))
	a.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	src, e := os.Open(a.file(d, f))
	if e != nil {
		http.NotFound(w, r)
		return
	}
	defer src.Close()
	ext := strings.ToLower(filepath.Ext(f.Name))
	disp := "attachment"
	kind := "application/octet-stream"
	if q.Get("view") == "1" {
		kind = map[string]string{".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8"}[ext]
		if kind != "" {
			disp = "inline"
		} else {
			kind = "application/octet-stream"
		}
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": f.Name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'; object-src 'self'; style-src 'unsafe-inline'")
	http.ServeContent(w, r, f.Name, time.Time{}, src)
}

type Request struct {
	Op, Ask, Revision                                                  string
	Days                                                               []string
	Shared                                                             File
	Project, Channel, Room, Nick, Mode, Peer, Goal, Next, Link, Post   string
	Files                                                              []string
	Lectures                                                           []Lecture
	Auto, Thursday                                                     bool
	Rev, Date, Accept, ID, Token, Page, Title, Text, Where, Host, Path string
	Remote, Write, Forget                                              bool
	Entry                                                              Entry
	Projects                                                           []Project
	Prefs                                                              json.RawMessage
}

func (a *App) execute(key string, r *http.Request) (Obj, error) {
	q := r.URL.Query()
	v := Request{}
	if key == "upload" || key == "restore" {
		v.Rev = q.Get("rev")
		v.Date = q.Get("date")
	} else if e := json.NewDecoder(io.LimitReader(r.Body, 16<<20)).Decode(&v); e != nil {
		return nil, errors.New("요청 내용을 확인해 주세요")
	}
	if key == "privacy" {
		return a.setPersonalLock(v.Write)
	}
	if personalOutbound(key, v) {
		a.extMu.RLock()
		defer a.extMu.RUnlock()
		if personalLocked(a.root) {
			return nil, lockMessage
		}
	}
	switch key {
	case "update":
		return a.update(r.Context(), v)
	case "host":
		return a.hostConfig(v)
	case "space":
		return a.roomAPI(r.Context(), v)
	case "slack-save":
		return a.configureSlack(v)
	case "slack-send":
		return a.sendSlack(r.Context(), v)
	case "notion":
		a.Lock()
		if v.Token != "" {
			a.token = strings.TrimSpace(v.Token)
		}
		tok := a.token
		a.Unlock()
		return notion(tok, v.Page, v.Title, v.Text, v.Write)
	case "git":
		t, e := gitLog(v.Date, v.Path, v.Host, v.Remote)
		return Obj{"text": t}, e
	case "pull":
		rows, e := serverDrafts(v.Host, v.Date)
		if e != nil {
			return nil, e
		}
		a.Lock()
		defer a.Unlock()
		n, e := a.collect(rows)
		return Obj{"added": n, "items": inbox(a.root, a.s.Accepted)}, e
	case "remote-read":
		b, e := remoteRead(v.Host, v.Path)
		if len(b) > 12<<20 {
			return nil, errors.New("미리보기는 12 MB까지 가능합니다")
		}
		return Obj{"text": string(b)}, e
	}
	var remote []byte
	if key == "remote-file" {
		var e error
		remote, e = remoteRead(v.Host, v.Path)
		if e != nil {
			return nil, e
		}
	}
	a.Lock()
	defer a.Unlock()
	switch key {
	case "inbox":
		return Obj{"items": inbox(a.root, a.s.Accepted), "rev": a.s.Rev}, nil
	case "status":
		exe, _ := os.Executable()
		return Obj{"version": version, "state": a.s, "localOnly": personalLocked(a.root), "slack": a.slackInfo(), "settings": a.p, "root": a.root, "exe": exe, "os": runtime.GOOS, "hasToken": a.token != "", "items": inbox(a.root, a.s.Accepted)}, nil
	case "prefs":
		// Only the changed fields arrive, so another window's settings survive.
		p := a.p
		if len(v.Prefs) > 0 {
			if e := json.Unmarshal(v.Prefs, &p); e != nil {
				return nil, errors.New("설정 내용을 확인해 주세요")
			}
		}
		p.Last = a.p.Last
		if v.Forget {
			a.token = ""
		} else if v.Token != "" {
			a.token = strings.TrimSpace(v.Token)
		}
		if err := a.preferences(p); err != nil {
			return nil, err
		}
		return Obj{"settings": a.p, "hasToken": a.token != ""}, nil
	case "show":
		folder := a.root
		if v.Where == "backup" {
			folder = expandHome(a.p.Backup)
		}
		if info, e := os.Stat(folder); !filepath.IsAbs(folder) || e != nil || !info.IsDir() {
			return nil, errors.New("저장 폴더가 아직 없습니다")
		}
		return Obj{}, opener(folder, false)
	case "backup":
		name, e := a.backup(a.p.Backup, "Dayfolio")
		if e != nil {
			return nil, e
		}
		p := a.p
		p.Last = name
		if e = a.preferences(p); e != nil {
			return nil, e
		}
		if v.Remote {
			host, folder := p.Server, p.Remote
			a.Unlock()
			e = uploadBackup(host, folder, name)
			a.Lock()
			if e != nil {
				return nil, fmt.Errorf("로컬 백업은 완료했습니다. 서버 전송 실패 · %v", e)
			}
		}
		return Obj{"settings": a.p, "path": name}, nil
	case "dismiss":
		if !ident.MatchString(v.ID) {
			return nil, errors.New("잘못된 ID입니다")
		}
		if strings.HasPrefix(v.ID, "remote-") {
			if e := atom(a.path("dismissed", v.ID), nil); e != nil {
				return nil, e
			}
		}
		err := os.Remove(a.path("inbox", v.ID+".json"))
		if os.IsNotExist(err) {
			err = nil
		}
		return Obj{}, err
	}
	if a.s.Rev != v.Rev {
		return nil, errors.New("다른 창에서 저장했습니다. 현재 내용을 복사한 뒤 새로고침하세요")
	}
	result := Obj{}
	var e error
	switch key {
	case "save":
		e = a.entry(v.Date, v.Entry, v.Accept)
	case "reuse":
		e = a.reuse(v)
	case "projects":
		e = a.projects(v.Projects)
	case "upload":
		e = a.attach(v.Date, q.Get("kind"), q.Get("name"), r.Body, maxFile)
	case "remote-file":
		e = a.attach(v.Date, v.Where, filepath.Base(v.Path), bytes.NewReader(remote), 128<<20)
	case "restore":
		result["rollback"], result["damaged"], e = a.restore(r.Body)
	default:
		return nil, errors.New("잘못된 요청입니다")
	}
	if e != nil {
		return nil, e
	}
	result["state"] = a.s
	return result, nil
}
func start(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	if len(args) > 0 && args[0] == "--serve" {
		detach(cmd)
	}
	if e := cmd.Start(); e != nil {
		return e
	}
	go cmd.Wait()
	return nil
}
func opener(target string, window bool) error {
	if window && os.Getenv("DAYFOLIO_BROWSER") != "default" {
		var browsers []string
		switch runtime.GOOS {
		case "darwin":
			for _, app := range []string{"Google Chrome", "Microsoft Edge", "Brave Browser"} {
				browsers = append(browsers, "/Applications/"+app+".app/Contents/MacOS/"+app)
			}
		case "windows":
			for _, p := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
				if base := os.Getenv(p); base != "" {
					browsers = append(browsers, filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe"), filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe"))
				}
			}
		default:
			for _, name := range []string{"google-chrome", "microsoft-edge", "chromium", "chromium-browser", "brave-browser"} {
				if bin, e := exec.LookPath(name); e == nil {
					browsers = append(browsers, bin)
				}
			}
		}
		for _, bin := range browsers {
			if _, e := os.Stat(bin); e == nil {
				if start(bin, "--app="+target, "--window-size=1450,950") == nil {
					return nil
				}
			}
		}
	}
	switch runtime.GOOS {
	case "darwin":
		return start("/usr/bin/open", target)
	case "windows":
		if window {
			return start("rundll32.exe", "url.dll,FileProtocolHandler", target)
		}
		return start("explorer.exe", target)
	default:
		return start("xdg-open", target)
	}
}

var localURL = regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]+/[a-f0-9]{32}/$`)

// An updated program takes over the address of the one it replaced, so the open window only reloads.
const resumeEnv = "DAYFOLIO_RESUME"

func run(root string, noOpen bool) error {
	headless := len(os.Args) > 1 && os.Args[1] == "hub"
	resume := os.Getenv(resumeEnv)
	os.Unsetenv(resumeEnv)
	if !localURL.MatchString(resume) {
		resume = ""
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	lock, err := acquire(filepath.Join(root, ".lock"))
	for i := 0; err != nil && resume != "" && i < 50; i++ {
		time.Sleep(200 * time.Millisecond)
		lock, err = acquire(filepath.Join(root, ".lock"))
	}
	if err != nil {
		if headless {
			return errors.New("이미 실행 중입니다. 연결 코드만 받으려면 Dayfolio pair를 실행하세요")
		}
		time.Sleep(250 * time.Millisecond)
		b, e := os.ReadFile(filepath.Join(root, ".active"))
		if e == nil && localURL.Match(b) {
			u := string(b)
			c := http.Client{Timeout: 2 * time.Second}
			if res, e := c.Get(u + "ping"); e == nil {
				res.Body.Close()
				if res.StatusCode == 204 {
					if noOpen {
						fmt.Println(u)
						return nil
					}
					return opener(u, true)
				}
			}
		}
		return fmt.Errorf("실행 중인 창을 확인하세요. %w", err)
	}
	defer lock.Close()
	cleanUpdates()
	db, e := openStore(root)
	if e != nil {
		return e
	}
	if headless {
		if len(os.Args) < 4 || slices.ContainsFunc(os.Args[4:], func(s string) bool { return s != "--pair" && s != "--auto-update" }) {
			return errors.New("Dayfolio hub NETBIRD_IP NICK [--pair] [--auto-update]")
		}
		ip := os.Args[2]
		if old := db.sharing.Client.IP; old != "" && old != ip {
			return errors.New("설정에 저장된 서버 주소와 일치하지 않습니다")
		}
		if _, err = db.hostConfig(Request{Op: "start", Host: ip, Nick: os.Args[3]}); err != nil {
			return err
		}
	}
	db.maintain()
	address, prefix := "127.0.0.1:0", "/"+id()+"/"
	if resume != "" {
		address, prefix, _ = strings.Cut(strings.TrimPrefix(resume, "http://"), "/")
		prefix = "/" + prefix
	}
	listener, e := net.Listen("tcp4", address)
	if e != nil {
		return e
	}
	defer listener.Close()
	app := &App{Store: db, host: listener.Addr().String(), prefix: prefix, sessions: map[string]time.Time{}, last: time.Now(), restart: make(chan struct{}, 1)}
	u := "http://" + app.host + app.prefix
	if e = atom(db.path(".active"), []byte(u)); e != nil {
		return e
	}
	defer os.Remove(db.path(".active"))
	if headless {
		// Printed only now: relay and pair commands need .active to exist.
		fmt.Println("Dayfolio ·", os.Args[2], "TCP", hubPort, "· 종료하려면 Ctrl+C")
		if slices.Contains(os.Args, "--pair") {
			if err = printPair(root); err != nil {
				return err
			}
		}
	}
	drained := make(chan struct{})
	srv := &http.Server{Handler: app, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10}
	if noOpen {
		if !headless {
			fmt.Println(u)
		}
	} else if resume == "" {
		if e = opener(u, true); e != nil {
			return e
		}
		go func() {
			time.Sleep(7 * time.Second)
			app.clients.Lock()
			unseen := len(app.sessions) == 0 && time.Since(app.last) > 6*time.Second
			app.clients.Unlock()
			if unseen && os.Getenv("DAYFOLIO_BROWSER") != "default" {
				if runtime.GOOS == "darwin" {
					start("/usr/bin/open", u)
				}
				if runtime.GOOS == "windows" {
					start("rundll32.exe", "url.dll,FileProtocolHandler", u)
				}
			}
		}()
	}
	var result error
	go func() {
		defer close(drained)
		tick := time.NewTicker(10 * time.Second)
		nextUpdate := time.Now().Add(time.Hour)
		autoUpdate := headless && slices.Contains(os.Args, "--auto-update")
		for {
			select {
			case <-app.restart:
				result = errRestart
			case <-tick.C:
				hosting := db.maintain()
				if autoUpdate && time.Now().After(nextUpdate) {
					nextUpdate = time.Now().Add(24 * time.Hour)
					v, done, e := updateNow(context.Background())
					if e != nil {
						log.Print(e)
					}
					if e == nil && done {
						log.Print("Dayfolio " + v + " 설치 완료 · 서버를 다시 시작합니다")
						result = errRestart
						break
					}
				}
				if hosting || noOpen || !app.expired() {
					continue
				}
			}
			break
		}
		db.closeHub()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(ctx)
	}()
	if e = srv.Serve(listener); e != http.ErrServerClosed {
		return e
	}
	<-drained
	if result == errRestart {
		os.Setenv(resumeEnv, u)
	}
	return result
}
func main() {
	// Read before an update moves the running file: Linux would then report the old copy.
	exe, exeErr := os.Executable()
	if len(os.Args) == 2 && (os.Args[1] == "version" || os.Args[1] == "update" || os.Args[1] == "desktop") {
		var e error
		switch os.Args[1] {
		case "version":
			fmt.Println(version)
		case "update":
			e = updateCLI()
		case "desktop":
			e = desktopEntry()
		}
		if e != nil {
			log.Print(e)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == "hub" || os.Args[1] == "pair" || os.Args[1] == "relay") {
		root, e := dataDir()
		if e == nil {
			if os.Args[1] == "relay" {
				e = relayCLI(root, os.Args[2:])
			} else if os.Args[1] == "pair" {
				e = printPair(root)
			} else {
				e = run(root, true)
			}
		}
		if e == errRestart {
			e = errors.Join(exeErr, relaunch(exe, os.Args[1:]))
		}
		if e != nil {
			log.Print(e)
			os.Exit(1)
		}
		return
	}
	root, e := dataDir()
	if e == nil {
		if len(os.Args) > 1 && os.Args[1] == "mcp" {
			mcp(root, slices.Contains(os.Args[2:], "--read"), os.Stdin, os.Stdout)
			return
		}
		if runtime.GOOS == "darwin" && !slices.Contains(os.Args, "--no-open") && !slices.Contains(os.Args, "--serve") {
			// LaunchServices can reopen the app while the loopback helper is still alive.
			if bin, err := os.Executable(); err == nil && start(bin, "--serve") == nil {
				return
			}
		}
		e = run(root, slices.Contains(os.Args, "--no-open"))
		if e == errRestart {
			e = errors.Join(exeErr, relaunch(exe, os.Args[1:]))
		}
	}
	if e != nil {
		log.Print(e)
		if root != "" {
			atom(filepath.Join(root, "startup-error.txt"), []byte(e.Error()))
			if !slices.Contains(os.Args, "--no-open") {
				opener(root, false)
			}
		}
		os.Exit(1)
	}
}
