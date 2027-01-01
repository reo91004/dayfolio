package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// The desktop window is a small program per system. It starts this one with --shell, loads the
// address printed on the first line, and closes this program's standard input when it quits.
// exitRestart tells it that an update replaced the app, so it must start again.
const exitRestart = 75

// notify wakes every open window. Windows never ask on their own, so an idle app stays asleep.
func (a *App) notify() {
	a.clients.Lock()
	defer a.clients.Unlock()
	for c := range a.windows {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// events is one open request per window. It is also how the app knows that a window is still there.
func (a *App) events(w http.ResponseWriter, r *http.Request) {
	c := make(chan struct{}, 1)
	a.clients.Lock()
	a.windows[c] = true
	a.closed = false
	a.clients.Unlock()
	defer func() {
		a.clients.Lock()
		delete(a.windows, c)
		a.last = time.Now()
		a.clients.Unlock()
		select {
		case a.left <- struct{}{}:
		default:
		}
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	out := http.NewResponseController(w)
	for line := "retry: 1000\n\n"; ; line = "data: changed\n\n" {
		if _, e := io.WriteString(w, line); e != nil || out.Flush() != nil {
			return
		}
		select {
		case <-c:
		case <-a.stopping:
			return
		case <-r.Context().Done():
			return
		}
	}
}

// expired reports that nobody is looking: at once after the desktop window quit, after a while for a browser tab.
func (a *App) expired() bool {
	a.clients.Lock()
	defer a.clients.Unlock()
	return !a.parent && len(a.windows) == 0 && (a.closed || time.Since(a.last) > 90*time.Second)
}

// waitForShell returns when the desktop window quits, also when it crashed.
func (a *App) waitForShell() {
	io.Copy(io.Discard, os.Stdin)
	a.clients.Lock()
	a.parent, a.closed = false, true
	a.clients.Unlock()
	a.left <- struct{}{}
}

// nudge tells a running app about a draft that another process wrote.
func nudge(root string) {
	b, e := os.ReadFile(filepath.Join(root, ".active"))
	if e != nil || !localURL.Match(b) {
		return
	}
	c := http.Client{Timeout: time.Second}
	if res, e := c.Get(string(b) + "nudge"); e == nil {
		res.Body.Close()
	}
}

// attachment opens the stored original.
func (a *App) attachment(v Request) (string, *os.File, error) {
	a.Lock()
	f, ok := a.find(v.Date, v.ID)
	a.Unlock()
	if !ok {
		return "", nil, errors.New("파일을 찾을 수 없습니다")
	}
	src, e := os.Open(a.file(v.Date, f))
	if os.IsNotExist(e) {
		e = errors.New("이 컴퓨터에 없는 파일입니다. 동기화가 끝나면 다시 열어 보세요")
	}
	return f.Name, src, e
}

const openTemp = "dayfolio-open-"

// cleanOpened removes copies that openOutside made more than a week ago.
func cleanOpened() {
	old, _ := filepath.Glob(filepath.Join(os.TempDir(), openTemp+"*"))
	for _, p := range old {
		if s, e := os.Stat(p); e == nil && time.Since(s.ModTime()) > 7*24*time.Hour {
			os.RemoveAll(p)
		}
	}
}

// openOutside shows a link or an attachment in the program the system uses for it. An attachment is
// opened as a copy, because the stored original must keep its contents.
func (a *App) openOutside(v Request) (Obj, error) {
	if v.Link != "" {
		if !strings.HasPrefix(v.Link, "https://") && !strings.HasPrefix(v.Link, "http://") {
			return nil, errors.New("열 수 없는 링크입니다")
		}
		return Obj{}, opener(v.Link)
	}
	name, src, e := a.attachment(v)
	if e != nil {
		return nil, e
	}
	defer src.Close()
	// Programs and scripts from someone else must not start with one click.
	if viewable[strings.ToLower(filepath.Ext(name))] == "" {
		return nil, errors.New("이 형식은 저장한 뒤 여세요")
	}
	dir, e := os.MkdirTemp("", openTemp)
	if e != nil {
		return nil, e
	}
	p, e := saveCopy(dir, name, src)
	if e != nil {
		return nil, e
	}
	return Obj{}, opener(p)
}

// download saves an attachment, or text made in the window, in the Downloads folder.
func (a *App) download(v Request) (Obj, error) {
	name, src := v.Title, io.Reader(strings.NewReader(v.Text))
	if v.ID != "" {
		n, f, e := a.attachment(v)
		if e != nil {
			return nil, e
		}
		defer f.Close()
		name, src = n, f
	}
	return toDownloads(name, src)
}

// exportOutline saves only to a folder chosen by the user, never a request path.
func exportOutline(ctx context.Context, v Request) (Obj, error) {
	dir, ok, e := folderDialog(ctx, "목차표 Markdown을 저장할 폴더를 고르세요")
	if e != nil {
		return nil, e
	}
	if !ok {
		return Obj{"typed": true}, nil
	}
	if dir == "" {
		return Obj{}, nil
	}
	path, e := saveCopy(dir, safeName(v.Title)+".md", strings.NewReader(v.Text))
	return Obj{"path": path}, e
}

func downloads() (string, error) {
	home, e := os.UserHomeDir()
	return filepath.Join(home, "Downloads"), e
}

func toDownloads(name string, src io.Reader) (Obj, error) {
	dir, e := downloads()
	if e != nil {
		return nil, e
	}
	if e = os.MkdirAll(dir, 0755); e != nil {
		return nil, e
	}
	p, e := saveCopy(dir, name, src)
	return Obj{"path": p}, e
}

// saveCopy never replaces a file that is already there.
func saveCopy(dir, name string, src io.Reader) (string, error) {
	name = safeName(name)
	ext := filepath.Ext(name)
	p := filepath.Join(dir, name)
	for i := 2; ; i++ {
		dst, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if errors.Is(e, os.ErrExist) {
			p = filepath.Join(dir, strings.TrimSuffix(name, ext)+" "+strconv.Itoa(i)+ext)
			continue
		}
		if e != nil {
			return "", e
		}
		_, e = io.Copy(dst, src)
		if e = errors.Join(e, dst.Close()); e != nil {
			os.Remove(p)
			return "", e
		}
		return p, nil
	}
}
