package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// The journal folder can be moved. The default place then keeps one small file that says where the
// journal is, so every way in finds it. A move copies everything, checks the copy, changes that file
// and restarts. The new program removes the old folder once it has opened the new one. Until that
// file changes, the old folder is the journal; from then on, the new one. Only one of the two has a
// journal.json that looks current: the copy gets it last, and the old one is renamed at the change.

const pointerName = "location.json"

// retiredName is the old folder's journal.json until the folder is removed.
const retiredName = "journal.moved.json"

// movingMark is in a folder while a copy into it is unfinished.
const movingMark = ".moving"

type pointer struct {
	Folder string
	Old    string `json:",omitempty"` // left to remove
}

// ownedHere are files that belong to a place, not to the journal.
var ownedHere = []string{pointerName, movingMark, ".lock", ".active", ".window.lock", "webview", "window.log"}

// leftHere may lie in the default place while the journal is elsewhere.
var leftHere = []string{"startup-error.txt", "window.json", "window.ini"}

func defaultDir() (string, error) {
	b, e := os.UserConfigDir()
	return filepath.Join(b, "Dayfolio"), e
}

// dataDir is the journal folder. With an error it returns the default place, where a window can show
// the error. A missing folder, such as on a drive that is not connected, must not start an empty journal.
func dataDir() (string, error) {
	if s := os.Getenv("DAYFOLIO_HOME"); s != "" {
		return filepath.Abs(s)
	}
	home, e := defaultDir()
	if e != nil {
		return "", e
	}
	var p pointer
	file := filepath.Join(home, pointerName)
	if e = readConfig(file, &p); e != nil {
		return home, fmt.Errorf("일지 폴더의 위치를 적은 파일을 읽지 못했습니다. %s %w", file, e)
	}
	if p.Folder == "" || p.Folder == home {
		return home, nil
	}
	if _, e = os.Stat(filepath.Join(p.Folder, "journal.json")); e != nil {
		return home, fmt.Errorf("일지 폴더를 찾을 수 없습니다.\n%s\n\n외장 드라이브라면 연결한 뒤 다시 여세요. 폴더를 직접 옮겼다면 %s 파일의 Folder 값을 새 경로로 고치세요.\n(%w)", p.Folder, file, e)
	}
	return p.Folder, nil
}

// entries lists a folder without the files in skip and without those the system adds by itself.
func entries(dir string, skip []string) ([]string, error) {
	list, e := os.ReadDir(dir)
	if errors.Is(e, os.ErrNotExist) {
		return nil, nil
	}
	out := []string{}
	for _, v := range list {
		if n := v.Name(); n != ".DS_Store" && n != "desktop.ini" && !slices.Contains(skip, n) {
			out = append(out, n)
		}
	}
	return out, e
}

// within reports that path is dir or inside it, also through links and other spellings.
func within(path, dir string) bool {
	d, e := os.Stat(dir)
	if e != nil {
		return false
	}
	for p := path; ; p = filepath.Dir(p) {
		if i, e := os.Stat(p); e == nil && os.SameFile(i, d) {
			return true
		}
		if p == filepath.Dir(p) {
			return false
		}
	}
}

func sameDir(a, b string) bool { return within(a, b) && within(b, a) }

// resolve follows the links in the part of a path that exists.
func resolve(path string) string {
	rest := ""
	for p := path; ; p = filepath.Dir(p) {
		if real, e := filepath.EvalSymlinks(p); e == nil {
			return filepath.Join(real, rest)
		}
		if p == filepath.Dir(p) {
			return path
		}
		rest = filepath.Join(filepath.Base(p), rest)
	}
}

// syncedBy names the program that copies this folder between computers, or returns "".
func syncedBy(path string) string {
	home, _ := os.UserHomeDir()
	for _, p := range []string{filepath.Clean(path), resolve(path)} {
		for _, part := range strings.Split(strings.ToLower(filepath.ToSlash(p)), "/") {
			switch {
			case part == "mobile documents":
				return "iCloud Drive"
			case part == "cloudstorage":
				return "클라우드 저장소"
			case part == "dropbox":
				return "Dropbox"
			case part == "onedrive" || strings.HasPrefix(part, "onedrive - "):
				return "OneDrive"
			case part == "google drive" || strings.HasPrefix(part, "googledrive-") || part == "my drive" || part == "내 드라이브":
				return "Google Drive"
			}
		}
		for _, v := range []string{"OneDrive", "OneDriveConsumer", "OneDriveCommercial"} {
			if d := os.Getenv(v); d != "" && within(p, d) {
				return "OneDrive"
			}
		}
		// "Desktop and Documents Folders" of iCloud Drive keeps the usual paths.
		for _, name := range []string{"Desktop", "Documents"} {
			if !within(p, filepath.Join(home, name)) {
				continue
			}
			if _, e := os.Stat(filepath.Join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", name)); e == nil {
				return "iCloud Drive"
			}
			if runtime.GOOS == "darwin" {
				out, _ := exec.Command("/usr/bin/defaults", "read", "com.apple.finder", "FXICloudDrive"+name).Output()
				if strings.TrimSpace(string(out)) == "1" {
					return "iCloud Drive"
				}
			}
		}
	}
	return ""
}

// destination returns where the journal goes when the user picks a folder: that folder when it is
// empty, else a new folder "Dayfolio" in it.
func (db *Store) destination(chosen string) (string, error) {
	if os.Getenv("DAYFOLIO_HOME") != "" {
		return "", errors.New("DAYFOLIO_HOME으로 정한 폴더는 앱에서 옮길 수 없습니다")
	}
	db.shareMu.Lock()
	hosting := len(db.sharing.Key) > 0
	db.shareMu.Unlock()
	if hosting {
		return "", errors.New("이 컴퓨터는 일지 폴더의 내용으로 공동 공간 서버를 운영합니다. 서버를 쓰는 동안에는 폴더를 옮길 수 없습니다")
	}
	chosen = filepath.Clean(expandHome(strings.TrimSpace(chosen)))
	if i, e := os.Stat(chosen); !filepath.IsAbs(chosen) || e != nil || !i.IsDir() {
		return "", errors.New("있는 폴더의 전체 경로를 적어 주세요")
	}
	home, e := defaultDir()
	if e != nil {
		return "", e
	}
	skip := func(dir string) []string {
		if sameDir(dir, home) {
			return slices.Concat(leftHere, ownedHere)
		}
		return nil
	}
	dest := chosen
	if list, e := entries(chosen, skip(chosen)); e != nil {
		return "", e
	} else if len(list) > 0 && !slices.Contains(list, movingMark) {
		dest = filepath.Join(chosen, "Dayfolio")
	}
	if within(dest, db.root) {
		if within(db.root, dest) {
			return "", errors.New("지금 쓰는 일지 폴더입니다")
		}
		return "", errors.New("지금 쓰는 일지 폴더 안으로는 옮길 수 없습니다")
	}
	if by := syncedBy(dest); by != "" {
		return "", errors.New(by + "가 동기화하는 폴더에는 둘 수 없습니다. 두 컴퓨터가 한 파일에 쓰면 글이 덮어써집니다. 여러 컴퓨터에서 쓰려면 ‘내 기기끼리 동기화’를 켜세요")
	}
	for _, d := range []string{chosen, dest} {
		_, unfinished := os.Stat(filepath.Join(d, movingMark))
		if _, e := os.Stat(filepath.Join(d, "journal.json")); e == nil && unfinished != nil && !within(db.root, d) {
			return "", errors.New("다른 Dayfolio 일지가 있는 폴더입니다. 다른 폴더를 고르세요. " + d)
		}
	}
	list, e := entries(dest, skip(dest))
	if e != nil {
		return "", errors.New("폴더를 만들거나 읽을 수 없습니다. " + dest)
	}
	if len(list) > 0 {
		if _, e := os.Stat(filepath.Join(dest, movingMark)); e != nil {
			return "", errors.New("비어 있지 않은 폴더입니다. 다른 폴더를 고르세요. " + dest)
		}
	}
	return dest, nil
}

func hashFile(path string) ([]byte, error) {
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	h := sha256.New()
	_, e = io.Copy(h, f)
	return h.Sum(nil), e
}

// copyChecked copies a file and reads the copy back, so an attachment arrives with the contents that
// its name stands for. It never replaces a file, such as one whose name differs only in case.
func copyChecked(src, dst string) (e error) {
	in, e := os.Open(src)
	if e != nil {
		return e
	}
	defer in.Close()
	info, e := in.Stat()
	if e != nil {
		return e
	}
	out, e := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if e != nil {
		return e
	}
	defer func() {
		if e != nil {
			_ = os.Remove(dst) // half a file must not pass for a copy
		}
	}()
	h := sha256.New()
	_, e = io.Copy(io.MultiWriter(out, h), in)
	if e = errors.Join(e, out.Sync(), out.Close()); e != nil {
		return e
	}
	got, e := hashFile(dst)
	if e == nil && string(got) != string(h.Sum(nil)) {
		e = errors.New("복사한 파일이 원본과 다릅니다. " + dst)
	}
	return e
}

func copyTree(from, to string) error {
	from, e := filepath.EvalSymlinks(from) // WalkDir does not look into a link
	if e != nil {
		return e
	}
	return filepath.WalkDir(from, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		rel, e := filepath.Rel(from, path)
		if e != nil || rel == "." {
			return e
		}
		if rel == "journal.json" {
			return nil // relocate copies it last
		}
		if slices.Contains(ownedHere, rel) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		dst := filepath.Join(to, rel)
		switch {
		case d.IsDir():
			return os.MkdirAll(dst, 0700)
		case d.Type()&fs.ModeSymlink != 0:
			target, e := os.Readlink(path)
			if e != nil {
				return e
			}
			return os.Symlink(target, dst)
		case d.Type().IsRegular():
			return copyChecked(path, dst)
		}
		return nil // a socket or pipe holds nothing
	})
}

// removeCopied deletes the files in dir that the journal at root also has, and those that only belong to
// a place. Anything else stays: somebody else put it there, or it is the only copy.
func removeCopied(dir, root string) error {
	dir, e := filepath.EvalSymlinks(dir)
	if errors.Is(e, fs.ErrNotExist) {
		return nil
	}
	if e != nil {
		return e
	}
	folders := []string{}
	e = filepath.WalkDir(dir, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		rel, e := filepath.Rel(dir, path)
		if e != nil || rel == "." || rel == pointerName {
			return e
		}
		own := rel == retiredName || slices.Contains(ownedHere, rel) || d.Name() == ".DS_Store" || d.Name() == "desktop.ini"
		if d.IsDir() {
			if own {
				if e = os.RemoveAll(path); e == nil {
					e = fs.SkipDir
				}
				return e
			}
			folders = append(folders, path)
			return nil
		}
		if _, e = os.Lstat(filepath.Join(root, rel)); own || e == nil {
			return os.Remove(path)
		}
		return nil
	})
	for _, f := range slices.Backward(folders) {
		_ = os.Remove(f) // only an empty one goes
	}
	return e
}

// relocate moves the journal to dest, which destination returned. The program must restart after it.
func (db *Store) relocate(dest string) (err error) {
	// Everything that writes into the folder waits. An answer from Notion can be slow, so it is cut off.
	defer db.noting.interrupt()()
	db.noting.round.Lock()
	defer db.noting.round.Unlock()
	db.sync.text.Lock()
	defer db.sync.text.Unlock()
	db.sync.files.Lock()
	defer db.sync.files.Unlock()
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	db.slackMu.Lock()
	defer db.slackMu.Unlock()
	db.refreshMu.Lock()
	defer db.refreshMu.Unlock()
	db.Lock()
	defer db.Unlock()

	home, e := defaultDir()
	if e != nil {
		return e
	}
	_, missing := os.Stat(dest)
	if e = os.MkdirAll(dest, 0700); e != nil {
		return fmt.Errorf("폴더를 만들 수 없습니다. %w", e)
	}
	// What an earlier try left behind.
	if _, e = os.Stat(filepath.Join(dest, movingMark)); e == nil {
		if e = removeCopied(dest, db.root); e != nil {
			return e
		}
	}
	if sameDir(dest, home) {
		for _, name := range leftHere {
			_ = os.Remove(filepath.Join(dest, name))
		}
	}
	if list, e := entries(dest, ownedHere); e != nil || len(list) > 0 {
		return errors.New("비어 있지 않은 폴더입니다. 다른 폴더를 고르세요. " + dest)
	}
	if e = atom(filepath.Join(dest, movingMark), nil); e != nil {
		return fmt.Errorf("폴더에 쓸 수 없습니다. %w", e)
	}
	lock, e := acquire(filepath.Join(dest, ".lock"))
	if e != nil {
		return e
	}
	old := db.root
	signedIn := []string{}
	defer func() {
		if err == nil {
			return
		}
		lock.Close()
		for _, service := range signedIn {
			_ = secretDelete(dest, service)
		}
		_ = removeCopied(dest, old)
		if missing != nil {
			_ = os.Remove(dest)
		}
	}()
	if e = copyTree(old, dest); e != nil {
		return fmt.Errorf("옮기지 못했습니다. 일지는 지금 폴더에 그대로 있습니다. %w", e)
	}
	// The system's secret store names a sign-in after the folder.
	plain := map[string]bool{}
	for service := range serviceName {
		if l, ok := db.linked(service); !ok || l.Expired {
			continue
		}
		v, e := secretLoad(old, service)
		if e == nil {
			plain[service], e = secretSave(dest, service, v)
		}
		if e != nil {
			return fmt.Errorf("%s 로그인 정보를 옮기지 못했습니다. 연결을 해제한 뒤 다시 옮기세요. %w", serviceName[service], e)
		}
		signedIn = append(signedIn, service)
	}
	if e = copyChecked(filepath.Join(old, "journal.json"), filepath.Join(dest, "journal.json")); e != nil {
		return fmt.Errorf("옮기지 못했습니다. 일지는 지금 폴더에 그대로 있습니다. %w", e)
	}
	if e = saveConfig(filepath.Join(home, pointerName), pointer{Folder: dest, Old: old}); e != nil {
		return e
	}
	// From here on the new folder is the journal. What is still written goes there.
	db.root, db.held = dest, lock
	retire(old)
	_ = os.Remove(filepath.Join(dest, movingMark))
	for service, p := range plain {
		if l, ok := db.linked(service); ok {
			l.Plain = p
			_ = db.setLink(service, &l)
		}
	}
	return nil
}

// retire keeps the folder that the journal left from passing for it. Should this fail, the next
// start tries again.
func retire(old string) {
	_ = os.Rename(filepath.Join(old, "journal.json"), filepath.Join(old, retiredName))
}

// removeMoved deletes the folder that the journal was moved from. It runs after the new one opened.
func (db *Store) removeMoved() error {
	if os.Getenv("DAYFOLIO_HOME") != "" {
		return nil
	}
	home, e := defaultDir()
	if e != nil {
		return e
	}
	var p pointer
	file := filepath.Join(home, pointerName)
	if e = readConfig(file, &p); e != nil || p.Folder != db.root {
		return e
	}
	_ = os.Remove(db.path(movingMark))
	if p.Old != "" && !sameDir(p.Old, db.root) {
		retire(p.Old) // the program may have ended right after the change
		// A tool that was still running may have left a draft there.
		drafts, _ := entries(filepath.Join(p.Old, "inbox"), nil)
		for _, name := range drafts {
			if _, e := os.Stat(db.path("inbox", name)); errors.Is(e, os.ErrNotExist) {
				if e = os.MkdirAll(db.path("inbox"), 0700); e == nil {
					e = copyChecked(filepath.Join(p.Old, "inbox", name), db.path("inbox", name))
				}
				if e != nil {
					return e
				}
			}
		}
		for service := range serviceName {
			if _, ok := db.linked(service); ok {
				_ = secretDelete(p.Old, service)
			}
		}
		if e = removeCopied(p.Old, db.root); e != nil {
			return e // tried again at the next start
		}
		if !sameDir(p.Old, home) {
			_ = os.Remove(p.Old)
		}
	}
	if p.Folder == home {
		return os.Remove(file)
	}
	return saveConfig(file, pointer{Folder: p.Folder})
}

// folderDialog asks with the system's own chooser. ok is false when there is none; an empty path means
// the user cancelled.
var folderDialog = func(ctx context.Context, prompt string) (path string, ok bool, err error) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "/usr/bin/osascript", "-e", "activate", "-e", `POSIX path of (choose folder with prompt "`+prompt+`")`)
	case "windows":
		cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-STA", "-Command",
			"Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "+
				"$d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='"+prompt+"'; if($d.ShowDialog() -eq 'OK'){$d.SelectedPath}")
	default:
		cmd = exec.CommandContext(ctx, "zenity", "--file-selection", "--directory", "--title="+prompt)
	}
	if _, e := exec.LookPath(cmd.Path); e != nil {
		if errors.Is(e, exec.ErrNotFound) || errors.Is(e, os.ErrNotExist) {
			return "", false, nil
		}
		return "", true, e
	}
	hideWindow(cmd)
	var said strings.Builder
	cmd.Stderr = &said
	out, e := cmd.Output()
	var exit *exec.ExitError
	cancelled := errors.As(e, &exit) && (runtime.GOOS == "darwin" && strings.Contains(said.String(), "-128") || runtime.GOOS == "linux" && exit.ExitCode() == 1)
	if cancelled {
		return "", true, nil
	}
	return strings.TrimRight(string(out), "\r\n"), true, e
}

// folderAPI is the button that moves the journal folder.
func (a *App) folderAPI(ctx context.Context, v Request) (Obj, error) {
	chosen := v.Path
	switch v.Op {
	case "choose":
		path, ok, e := folderDialog(ctx, "일지를 옮길 폴더를 고르세요")
		if e != nil {
			return nil, e
		}
		if !ok {
			return Obj{"typed": true}, nil
		}
		if path == "" {
			return Obj{}, nil
		}
		chosen = path
	case "check", "move":
	default:
		return nil, errors.New("잘못된 요청입니다")
	}
	dest, e := a.destination(chosen)
	if e != nil || v.Op != "move" {
		return Obj{"path": chosen, "dest": dest}, e
	}
	a.clients.Lock()
	open := len(a.windows)
	a.clients.Unlock()
	if open > 1 {
		return nil, errors.New("Dayfolio 창이 여러 개 열려 있습니다. 다른 창을 닫은 뒤 옮기세요")
	}
	if !a.updating.TryLock() {
		return nil, errors.New("업데이트를 설치하고 있습니다")
	}
	a.stopAnswers() // the assistant's tools write here too
	// It stays locked: the program ends now.
	if e = a.relocate(dest); e != nil {
		a.updating.Unlock()
		return nil, e
	}
	select {
	case a.restart <- struct{}{}:
	default:
	}
	return Obj{"dest": dest}, nil
}
