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
	"maps"
	"mime"
	"mime/multipart"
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
	windows      map[chan struct{}]bool
	last         time.Time
	parent       bool // the desktop window that started this program is still there
	closed       bool // it is gone, and no other window connected since
	left         chan struct{}
	stopping     chan struct{}
	updating     sync.Mutex
	answering    sync.Mutex
	answers      map[string]*answering // the conversations with an answer on its way, by their key
	restart      chan struct{}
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
	switch key {
	case "nudge":
		a.notify()
		fallthrough
	case "ping":
		w.WriteHeader(204)
		return
	case "events":
		a.events(w, r)
		return
	}
	if key == "file" && r.Method == "GET" {
		a.serveFile(w, r)
		return
	}
	if strings.HasPrefix(key, "api/") {
		if r.Method != "POST" || r.Header.Get("X-Dayfolio") != "1" {
			http.Error(w, "invalid request", 403)
			return
		}
		if key == "api/peek" {
			a.peek(w, r) // a file is streamed
			return
		}
		if key == "api/ask" {
			a.ask(w, r) // the answer is streamed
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
	// Only pdf.js, KaTeX and the readers of other documents have folders of their own.
	if !fs.ValidPath(key) || strings.Contains(key, "/") && !strings.HasPrefix(key, "pdfjs/") && !strings.HasPrefix(key, "documents/") && !strings.HasPrefix(key, "katex/") {
		http.NotFound(w, r)
		return
	}
	dir := "web/"
	if strings.HasSuffix(key, ".txt") {
		dir = "licenses/"
	}
	// This one is embedded compressed, at a third of its size.
	if key == "documents/hwp.wasm" {
		key += ".gz"
		w.Header().Set("Content-Type", "application/wasm")
		w.Header().Set("Content-Encoding", "gzip")
	}
	data, e := assets.ReadFile(dir + key)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	// pdf.js decodes scanned pages with WebAssembly, and Hangul documents are read with it. Both do so in a
	// worker, and it is allowed nowhere else.
	if key == "pdfjs/worker.js" || key == "documents/hwp.js" {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'")
	}
	if key == "font.woff2" {
		w.Header().Set("Cache-Control", "private, max-age=86400")
	}
	http.ServeContent(w, r, key, time.Time{}, bytes.NewReader(data))
}

// viewable lists the attachments that open directly. Everything else is only downloaded.
var viewable = map[string]string{".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".hwp": "application/x-hwp", ".hwpx": "application/hwp+zip", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8"}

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
		kind = viewable[ext]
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
	GoalItem, KnownGoal                                                *Goal
	Sources                                                            []DraftMaterial
	Op, Ask, Revision, Password, Account                               string
	Days                                                               []string
	Shared                                                             File
	Project, Channel, Room, Nick, Mode, Peer, Goal, Next, Link, Post   string
	Parent, Paper                                                      string
	Pages                                                              []string // the words of a paper
	Replies                                                            int
	uploads                                                            []*multipart.FileHeader // files of a post that are not in the journal
	Files                                                              []string
	Lectures                                                           []Lecture
	Auto, Thursday                                                     bool
	Rev, Date, Accept, ID, Token, Page, Title, Text, Where, Host, Path string
	Remote, Write, Forget                                              bool
	Entry                                                              Entry
	Projects                                                           []Project
	Sections, KnownSections                                            []Section
	Base                                                               *Entry           // the day an edit started from
	Left                                                               map[string]Entry // what is left of the days deleted with a project
	Known                                                              []Project        // the projects an edit started from
	Prefs                                                              json.RawMessage
}

func (a *App) execute(key string, r *http.Request) (Obj, error) {
	q := r.URL.Query()
	v := Request{}
	if key == "upload" || key == "restore" {
		v.Rev = q.Get("rev")
		v.Date = q.Get("date")
	} else if key == "download" && r.Header.Get("Content-Type") == "application/octet-stream" {
		return toDownloads(q.Get("name"), http.MaxBytesReader(nil, r.Body, maxFile)) // made in the window
	} else if key == "space" && strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		// A post with files from this computer. The server removes the temporary copies after the answer.
		r.Body = http.MaxBytesReader(nil, r.Body, postLimit+1<<20)
		if r.ParseMultipartForm(1<<20) != nil || json.Unmarshal([]byte(r.FormValue("meta")), &v) != nil || v.Op != "publish" {
			return nil, errors.New("첨부 파일을 읽지 못했습니다. 합계 256 MiB까지 올릴 수 있습니다")
		}
		v.uploads = r.MultipartForm.File["file"]
	} else if e := json.NewDecoder(io.LimitReader(r.Body, 40<<20)).Decode(&v); e != nil {
		return nil, errors.New("요청 내용을 확인해 주세요")
	}
	if key == "privacy" {
		out, e := a.setPersonalLock(v.Write)
		if e == nil && v.Write {
			a.stopAnswers()
		}
		return out, e
	}
	if personalOutbound(key, v) {
		a.extMu.RLock()
		defer a.extMu.RUnlock()
		if personalLocked(a.root) {
			return nil, lockMessage
		}
	}
	switch key {
	case "daily-draft":
		return a.dailyDraft(r.Context(), v)
	case "assistant":
		return a.assistant(r.Context(), v)
	case "looks":
		if e := a.keepLooks(v.Text); e != nil {
			return nil, e
		}
		a.Lock()
		defer a.Unlock()
		return Obj{"sync": a.syncInfo()}, nil
	case "ssh-hosts":
		return Obj{"hosts": sshHosts()}, nil
	case "folders":
		return subFolders(r.Context(), v.Host, v.Path)
	case "open":
		return a.openOutside(v)
	case "download":
		return a.download(v)
	case "outline-export":
		return exportOutline(r.Context(), v)
	case "update":
		return a.update(r.Context(), v)
	case "host":
		return a.hostConfig(v)
	case "folder":
		return a.folderAPI(r.Context(), v)
	case "space":
		return a.roomAPI(r.Context(), v)
	case "sync":
		return a.syncAPI(r.Context(), v)
	case "slack-save":
		return a.configureSlack(v)
	case "slack-send":
		return a.sendSlack(r.Context(), v)
	case "connect", "disconnect", "notion", "notion-search", "notion-pick", "notion-sync", "slack-channels", "tools":
		return a.connectAPI(r.Context(), key, v)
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
		return Obj{"items": inbox(a.root, a.s.Accepted), "rev": a.s.Rev, "sync": a.syncInfo(), "mirror": a.notionInfo(), "links": a.linkInfo(), "slack": a.slackInfo()}, nil
	case "goals":
		if e := a.saveGoal(v); e != nil {
			return nil, e
		}
		return Obj{"state": a.s}, nil
	case "status":
		exe, _ := os.Executable()
		return Obj{"version": version, "state": a.s, "sync": a.syncInfo(), "mirror": a.notionInfo(), "localOnly": personalLocked(a.root), "slack": a.slackInfo(), "links": a.linkInfo(), "settings": a.p, "root": a.root, "exe": exe, "home": otherHome(a.root), "os": runtime.GOOS, "hasToken": a.hasNotion(), "items": inbox(a.root, a.s.Accepted)}, nil
	case "prefs":
		// The secret store is asked without the journal lock.
		if v.Forget || v.Token != "" {
			a.Unlock()
			e := a.setNotionToken(r.Context(), v.Token, v.Forget)
			a.Lock()
			if e != nil {
				return nil, e
			}
		}
		// Only the changed fields arrive, so another window's settings survive.
		p := a.p
		p.Folders = nil // decoded afresh, never into the list in use
		p.Keys = nil    // the changed keys arrive whole, so that one can go back to its usual key
		p.PDFPages, p.Folded, p.Sizes, p.Outlines = maps.Clone(p.PDFPages), maps.Clone(p.Folded), maps.Clone(p.Sizes), maps.Clone(p.Outlines)
		p.AI.Ask.Models, p.AI.Translate.Models = maps.Clone(p.AI.Ask.Models), maps.Clone(p.AI.Translate.Models)
		if len(v.Prefs) > 0 {
			if e := json.Unmarshal(v.Prefs, &p); e != nil {
				return nil, errors.New("설정 내용을 확인해 주세요")
			}
		}
		if p.Folders == nil {
			p.Folders = a.p.Folders
		} else if e := validFolders(p.Folders); e != nil {
			return nil, e
		}
		if p.Keys == nil {
			p.Keys = a.p.Keys
		} else if e := validKeys(p.Keys); e != nil {
			return nil, e
		}
		p.Last = a.p.Last
		if err := a.preferences(p); err != nil {
			return nil, err
		}
		return Obj{"settings": a.p, "hasToken": a.hasNotion()}, nil
	case "show":
		folder := a.root
		switch v.Where {
		case "backup":
			folder = expandHome(a.p.Backup)
		case "downloads":
			folder, _ = downloads()
		}
		if info, e := os.Stat(folder); !filepath.IsAbs(folder) || e != nil || !info.IsDir() {
			return nil, errors.New("저장 폴더가 아직 없습니다")
		}
		return Obj{}, opener(folder)
	case "backup":
		// Attachments still on their way from another device must not keep the rest from being saved.
		name, damaged, e := a.backup(a.p.Backup, "Dayfolio")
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
				missing := ""
				if len(damaged) > 0 {
					missing = fmt.Sprintf(". 백업에서 빠진 첨부 파일 %d개 · %s", len(damaged), strings.Join(damaged, ", "))
				}
				return nil, fmt.Errorf("로컬 백업은 완료했습니다. 서버 전송 실패 · %v%s", e, missing)
			}
		}
		return Obj{"settings": a.p, "path": name, "damaged": damaged}, nil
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
		a.changed()
		return Obj{}, err
	}
	// A day and the project list join what changed elsewhere since the window read them. Attaching
	// only adds. Everything else needs the journal that the window shows.
	merges := key == "save" && v.Base != nil || key == "projects" && v.Known != nil || key == "sections" || key == "upload" || key == "reuse" || key == "remote-file"
	if a.s.Rev != v.Rev && (key == "restore" || v.Left != nil) {
		// The page sends the revision it showed when the dialog opened.
		return nil, errors.New("확인하는 동안 일지가 바뀌었습니다. 창을 닫고 내용을 다시 확인하세요")
	}
	if a.s.Rev != v.Rev && !merges {
		return nil, errors.New("다른 창에서 일지를 바꿨습니다. 현재 내용을 복사한 뒤 앱을 다시 실행하세요")
	}
	result := Obj{}
	var e error
	before := a.s.Entries[v.Date].Files
	switch key {
	case "save":
		if v.Accept != "" && slices.Contains(a.s.Accepted, v.Accept) {
			return nil, errors.New("이미 일지에 추가한 초안입니다")
		}
		if v.Base != nil {
			v.Entry = a.rebase(v.Date, *v.Base, v.Entry)
		}
		e = a.entry(v.Date, v.Entry, v.Accept)
	case "reuse":
		e = a.reuse(v)
	case "projects":
		if !slices.Equal(fixParents(v.Projects), v.Projects) {
			return nil, errors.New("상위 프로젝트를 확인하세요")
		}
		if v.Known != nil {
			v.Projects = mergeProjects(v.Known, v.Projects, a.s.Projects)
		}
		e = a.projects(v.Projects, v.Left)
	case "sections":
		// A removed item that some day still uses is kept, so a list can have grown beyond the limit.
		if len(itemsOf(v.Sections)) > max(maxSections, len(itemsOf(a.s.Sections))) {
			return nil, errors.New("항목은 20개까지 만들 수 있습니다")
		}
		e = a.sections(mergeSections(v.KnownSections, v.Sections, a.s.Sections))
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
	// The window may not know every file of the day yet, so it learns which one this request added.
	for _, f := range a.s.Entries[v.Date].Files {
		if !slices.ContainsFunc(before, func(x File) bool { return x.ID == f.ID }) {
			result["added"] = f
		}
	}
	result["state"] = a.s
	return result, nil
}

func start(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	if e := cmd.Start(); e != nil {
		return e
	}
	go cmd.Wait()
	return nil
}

// opener shows a link, a file or a folder in the program the system uses for it.
func opener(target string) error {
	switch runtime.GOOS {
	case "darwin":
		return start("/usr/bin/open", target)
	case "windows":
		return start("rundll32.exe", "url.dll,FileProtocolHandler", target)
	default:
		cmd := exec.Command("xdg-open", target)
		if e := cmd.Start(); e != nil {
			return e
		}
		// It says only at its end that no program could be opened. Without a desktop it stays as long as the program.
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case e := <-done:
			return e
		case <-time.After(3 * time.Second):
			return nil
		}
	}
}

// running returns the address of the copy that uses this folder now.
func running(root string) string {
	b, e := os.ReadFile(filepath.Join(root, ".active"))
	if e != nil || !localURL.Match(b) {
		return ""
	}
	c := http.Client{Timeout: 2 * time.Second}
	res, e := c.Get(string(b) + "ping")
	if e != nil {
		return ""
	}
	res.Body.Close()
	if res.StatusCode != 204 {
		return ""
	}
	return string(b)
}

var localURL = regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]+/[a-f0-9]{32}/$`)

// An updated program takes over the address of the one it replaced, so the open window only reloads.
const resumeEnv = "DAYFOLIO_RESUME"

func run(root string, noOpen bool) error {
	headless := len(os.Args) > 1 && os.Args[1] == "hub"
	shell := slices.Contains(os.Args, "--shell")
	resume := os.Getenv(resumeEnv)
	os.Unsetenv(resumeEnv)
	if !localURL.MatchString(resume) {
		resume = ""
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	lock, err := acquire(filepath.Join(root, ".lock"))
	// Another copy holds the lock: it is running, just starting, or about to quit.
	for i := 0; err != nil && i < 50; i++ {
		if u := running(root); u != "" && resume == "" {
			if headless {
				return errors.New("이미 실행 중입니다. 연결 코드만 받으려면 Dayfolio pair를 실행하세요")
			}
			if noOpen {
				fmt.Println(u)
				return nil
			}
			return opener(u)
		}
		time.Sleep(200 * time.Millisecond)
		lock, err = acquire(filepath.Join(root, ".lock"))
	}
	if err != nil {
		return fmt.Errorf("실행 중인 창을 확인하세요. %w", err)
	}
	defer lock.Close()
	cleanUpdates()
	cleanOpened()
	db, e := openStore(root)
	if e != nil {
		return e
	}
	if e = db.removeMoved(); e != nil {
		log.Print("옮기기 전의 폴더를 지우지 못했습니다. ", e)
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
	app := &App{Store: db, parent: shell && resume == "", host: listener.Addr().String(), prefix: prefix, windows: map[chan struct{}]bool{}, last: time.Now(), left: make(chan struct{}, 1), stopping: make(chan struct{}), restart: make(chan struct{}, 1)}
	db.changed = app.notify
	app.dropOldTemps()
	go db.syncNow(context.Background())
	go db.notionNow(context.Background())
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
	// After an update the open window finds the same address again.
	if resume == "" && !headless {
		if noOpen {
			fmt.Println(u)
		} else if e = opener(u); e != nil {
			return e
		}
	}
	if shell {
		// The window reads the error output only once this program stopped, and may be gone by then.
		log.SetOutput(io.Discard)
	}
	if app.parent {
		go app.waitForShell()
	}
	srv.RegisterOnShutdown(func() { close(app.stopping) })
	var result error
	go func() {
		defer close(drained)
		// A server reopens its port soon after the network returns. A desktop app may sleep.
		pause := time.Minute
		if headless {
			pause = 10 * time.Second
		}
		tick := time.NewTicker(pause)
		nextUpdate := time.Now().Add(time.Hour)
		autoUpdate := headless && slices.Contains(os.Args, "--auto-update")
		for {
			select {
			case <-app.restart:
				result = errRestart
			case <-app.left:
			case <-tick.C:
			}
			if result == nil {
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
				// While this computer serves shared spaces it keeps running without a window.
				if hosting || (noOpen && !shell) || !app.expired() {
					continue
				}
			}
			break
		}
		db.closeHub()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(ctx)
		// Shorter than a new start waits for this program to end.
		db.finishSync(6 * time.Second)
		// A sign-in that is being renewed has already used up its old token, so its new one is saved first.
		db.refreshMu.Lock()
	}()
	if e = srv.Serve(listener); e != http.ErrServerClosed {
		return e
	}
	<-drained
	if result == errRestart {
		app.clients.Lock()
		defer app.clients.Unlock()
		if app.parent {
			return errNewWindow
		}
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
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		// The folder is looked up at every call, because the journal can move while a tool is running.
		folder, home := dataDir, ""
		if i := slices.Index(os.Args, "--home"); i > 0 && i+1 < len(os.Args) {
			home = os.Args[i+1]
			folder = func() (string, error) { return home, nil }
		}
		scope, done := assistantScope(home, os.Args[2:])
		defer done()
		mcp(folder, slices.Contains(os.Args[2:], "--read"), scope, os.Stdin, os.Stdout)
		return
	}
	root, e := dataDir()
	if e != nil && len(os.Args) == 1 && root != "" && showWindow(root) {
		// The window starts this program again, which fails the same way and tells it why.
		return
	}
	if e == nil {
		// After an update a page that is still open waits for this program, not for a new window.
		if len(os.Args) == 1 && os.Getenv(resumeEnv) == "" && showWindow(root) {
			return
		}
		shell := slices.Contains(os.Args, "--shell")
		e = run(root, shell || slices.Contains(os.Args, "--no-open"))
		if e == errNewWindow {
			os.Exit(exitRestart)
		}
		if e == errRestart {
			e = errors.Join(exeErr, relaunch(exe, os.Args[1:]))
		}
	}
	if e != nil {
		// The desktop window shows this text to the user as it is.
		fmt.Fprintln(os.Stderr, e)
		if root != "" {
			atom(filepath.Join(root, "startup-error.txt"), []byte(e.Error()))
			if !slices.Contains(os.Args, "--no-open") && !slices.Contains(os.Args, "--shell") {
				opener(root)
			}
		}
		os.Exit(1)
	}
}
