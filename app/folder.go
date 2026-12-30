package main

// Research folders, and the only ways the assistant can look into one: list, read, search, Git log and
// one commit. Nothing here writes, and the model never chooses a command.

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

type Folder struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Host    string `json:"host"` // empty means this computer
	Path    string `json:"path"`
	Project string `json:"project"`
}

func validFolders(list []Folder) error {
	seen := map[string]bool{}
	for _, f := range list {
		if !ident.MatchString(f.ID) || seen[f.ID] || strings.TrimSpace(f.Name) == "" || len(f.Name) > 160 {
			return errors.New("연구 폴더의 이름을 확인해 주세요")
		}
		seen[f.ID] = true
		if f.Host != "" && !remoteHost.MatchString(f.Host) {
			return errors.New("SSH 서버 이름 또는 user@host 형식으로 입력하세요")
		}
		if f.Path == "" || len(f.Path) > 2048 || ctrl.MatchString(f.Path) {
			return errors.New("연구 폴더의 경로를 확인해 주세요")
		}
		if f.Host == "" && !filepath.IsAbs(expandHome(f.Path)) {
			return errors.New("이 컴퓨터의 폴더는 전체 경로를 입력하세요")
		}
	}
	return nil
}

// oldFolders turns the one server repository and the one local repository of earlier versions into entries.
func oldFolders(p Prefs) []Folder {
	var list []Folder
	add := func(id, host, dir string) {
		if dir != "" {
			list = append(list, Folder{ID: id, Name: path.Base(filepath.ToSlash(dir)), Host: host, Path: dir})
		}
	}
	if p.Server != "" {
		add("remote", p.Server, p.Repo)
	}
	add("local", "", p.Local)
	return list
}

// sshHosts lists the names in the SSH settings, for suggestions. Nothing else is read out of them.
func sshHosts() []string {
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, ".ssh")
	names := []string{}
	var read func(string, int)
	read = func(file string, depth int) {
		f, e := os.Open(file)
		if e != nil {
			return
		}
		defer f.Close()
		for s := bufio.NewScanner(f); s.Scan(); {
			words := strings.Fields(strings.Replace(s.Text(), "=", " ", 1))
			if len(words) < 2 {
				continue
			}
			for _, w := range words[1:] {
				w = strings.Trim(w, `"`)
				switch strings.ToLower(words[0]) {
				case "host":
					if !strings.ContainsAny(w, "*?!") && remoteHost.MatchString(w) && !slices.Contains(names, w) {
						names = append(names, w)
					}
				case "include":
					if w = expandHome(w); !filepath.IsAbs(w) {
						w = filepath.Join(dir, w)
					}
					files, _ := filepath.Glob(w)
					for _, x := range files {
						if depth < 3 {
							read(x, depth+1)
						}
					}
				}
			}
		}
	}
	read(filepath.Join(dir, "config"), 0)
	return names
}

var secretName = regexp.MustCompile(`^(\.env.*|.*\.env|id_(rsa|dsa|ecdsa|ed25519).*|.*\.(pem|key|p12|pfx|ppk|jks|keystore)|\.?netrc|_netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|auth\.json|\.?token(\.json|\.txt)?|.*(credential|secret).*)$`)
var secretDirs = []string{".git", ".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker"}
var skipDirs = []string{".git", "node_modules", "__pycache__", ".venv", "venv"}
var privateKey = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)

// The disk of a Mac takes these letters for the plain ones, and ToLower does not.
var sameLetters = strings.NewReplacer("ſ", "s", "ß", "ss", "ﬅ", "st", "ﬆ", "st")

// secret says whether a path inside the folder stays closed. Disks on macOS and Windows ignore case.
func secret(rel string) bool {
	parts := strings.Split(sameLetters.Replace(strings.ToLower(filepath.ToSlash(rel))), "/")
	for _, p := range parts {
		if slices.Contains(secretDirs, p) || secretName.MatchString(p) {
			return true
		}
	}
	return false
}

// inside accepts a relative path that stays in the folder before any link is followed.
func inside(p string) (string, error) {
	p = path.Clean("./" + p)
	bad := len(p) > 2048 || ctrl.MatchString(p) || !filepath.IsLocal(filepath.FromSlash(p))
	// Windows opens ".env." and ".env::$DATA" as .env.
	if runtime.GOOS == "windows" && p != "." {
		for _, x := range strings.Split(p, "/") {
			bad = bad || strings.Contains(x, ":") || strings.TrimRight(x, ". ") != x
		}
	}
	if bad {
		return "", errors.New("use a path relative to the research folder")
	}
	if secret(p) {
		return "", errSecret
	}
	return p, nil
}

var errSecret = errors.New("this file may hold secrets and cannot be opened")
var errOutside = errors.New("no such file inside the research folder")
var errBig = errors.New("the file is too large to search")

const (
	toolOutput = 60000   // characters one tool call may return
	fileLimit  = 4 << 20 // the largest file that is read
	findLimit  = 2 << 20 // files from this size on are searched only when named
	bigLimit   = 64 << 20
	listLimit  = 600
	hitLimit   = 200
)

type capped struct {
	bytes.Buffer
	max int
}

func (c *capped) Write(p []byte) (int, error) {
	if n := c.max - c.Len(); n > 0 {
		c.Buffer.Write(p[:min(n, len(p))])
	}
	return len(p), nil
}

func cut(s string) string {
	if len(s) <= toolOutput {
		return s
	}
	return strings.ToValidUTF8(s[:toolOutput], "") + "\n… (cut; ask for a smaller part)"
}

// reader looks into one folder. ssh holds the options that let its calls share a connection.
type reader struct {
	Folder
	ssh []string
}

func newReader(f Folder) (*reader, func()) {
	r := &reader{Folder: f}
	if f.Host == "" || runtime.GOOS == "windows" {
		return r, func() {}
	}
	// A socket path must be short, and the temporary folder of macOS is not.
	dir, e := os.MkdirTemp("/tmp", "df")
	if e != nil {
		return r, func() {}
	}
	r.ssh = []string{"-oControlMaster=auto", "-oControlPath=" + dir + "/%C", "-oControlPersist=60"}
	return r, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		exec.CommandContext(ctx, "ssh", append(append([]string{}, r.ssh...), "-O", "exit", "--", f.Host)...).Run()
		os.RemoveAll(dir)
	}
}

func runCapped(c *exec.Cmd, max int) ([]byte, error) {
	out, errs := &capped{max: max}, &capped{max: 600}
	c.Stdout, c.Stderr, c.WaitDelay = out, errs, 2*time.Second
	if e := c.Run(); e != nil && !errors.Is(e, exec.ErrWaitDelay) {
		return nil, fmt.Errorf("%w %s", e, strings.TrimSpace(errs.String()))
	}
	return out.Bytes(), nil
}

// remote runs one of the fixed scripts below on the server with sh, whatever the login shell is.
func (r *reader) remote(ctx context.Context, script string, max int) ([]byte, error) {
	c, e := sshCmd(ctx, r.Host, "exec sh -c "+shellq(script), r.ssh...)
	if e != nil {
		return nil, e
	}
	b, e := runCapped(c, max)
	var exit *exec.ExitError
	if errors.As(e, &exit) {
		switch exit.ExitCode() {
		case 3:
			return nil, errors.New("the research folder does not exist on the server")
		case 4:
			return nil, errOutside
		case 5:
			return nil, errBig
		}
	}
	return b, e
}

func (r *reader) remoteRoot() (string, error) {
	if r.Path == "~" {
		return `"$HOME"`, nil
	}
	return remotePath(r.Path)
}

// resolve is shell that follows every link of p, leaves the physical path in $real and its place in the
// folder in $rel, and stops unless that is inside the folder. Only $real is opened afterwards.
func (r *reader) resolve(p string) (string, error) {
	root, e := r.remoteRoot()
	if e != nil {
		return "", e
	}
	return `unset CDPATH; cd -P -- ` + root + ` || exit 3; root=$(pwd -P; echo .); root=${root%??}; ` +
		`p=` + shellq("./"+p) + `; n=0; while [ -L "$p" ]; do n=$((n+1)); [ $n -le 20 ] || exit 4; ` +
		`t=$(readlink "$p"); case $t in /*) p=$t;; *) p=$(dirname "$p")/$t;; esac; done; ` +
		`if [ -d "$p" ]; then cd -P -- "$p" || exit 4; real=$(pwd -P; echo .); real=${real%??}; name=.; ` +
		`else [ -f "$p" ] || exit 4; cd -P -- "$(dirname "$p")" || exit 4; d=$(pwd -P; echo .); d=${d%??}; ` +
		`name=./$(basename "$p"); real=$d/${name#./}; [ -f "$real" ] && [ ! -L "$real" ] || exit 4; fi; ` +
		`case $real in "$root"|"${root%/}"/*) ;; *) exit 4;; esac; ` +
		`nl=$(printf "\n."); nl=${nl%.}; case $real in *"$nl"*) exit 4;; esac; ` +
		`rel=${real#"${root%/}"}; rel=${rel#/}; printf "%s\n" "$rel"`, nil
}

// local opens the folder and follows the links of p. os.Root refuses anything that would leave it.
func (r *reader) local(p string) (*os.Root, string, error) {
	base, e := filepath.EvalSymlinks(expandHome(r.Path))
	if e != nil {
		return nil, "", errors.New("the research folder does not exist")
	}
	full, e := filepath.EvalSymlinks(filepath.Join(base, filepath.FromSlash(p)))
	if e != nil {
		return nil, "", errOutside
	}
	rel, e := filepath.Rel(base, full)
	if e != nil || !filepath.IsLocal(rel) {
		return nil, "", errOutside
	}
	if secret(rel) {
		return nil, "", errSecret
	}
	root, e := os.OpenRoot(base)
	return root, filepath.ToSlash(rel), e
}

// open returns a regular file's content and its place in the folder, at most max bytes.
func (r *reader) open(ctx context.Context, p string, max int) (string, []byte, error) {
	if r.Host != "" {
		s, e := r.resolve(p)
		if e != nil {
			return "", nil, e
		}
		out, e := r.remote(ctx, s+fmt.Sprintf(`; [ -f "$real" ] || exit 4; head -c %d < "$real"`, max+1), max+4096)
		if e != nil {
			return "", nil, e
		}
		rel, data, _ := bytes.Cut(out, []byte("\n"))
		if secret(string(rel)) {
			return "", nil, errSecret
		}
		return string(rel), data, nil
	}
	root, rel, e := r.local(p)
	if e != nil {
		return "", nil, e
	}
	defer root.Close()
	if info, e := root.Stat(rel); e != nil || !info.Mode().IsRegular() {
		return "", nil, errOutside
	}
	f, e := root.Open(rel)
	if e != nil {
		return "", nil, errOutside
	}
	defer f.Close()
	data, e := io.ReadAll(io.LimitReader(f, int64(max)+1))
	return rel, data, e
}

// check tells whether the folder can be read at all, before a tool is started for it.
func (r *reader) check(ctx context.Context) error {
	if r.Host == "" {
		if info, e := os.Stat(expandHome(r.Path)); e != nil || !info.IsDir() {
			return errors.New("연구 폴더가 없습니다. ‘외부 연동’의 ‘연구 폴더’에서 경로를 확인하세요")
		}
		return nil
	}
	s, e := r.resolve(".")
	if e != nil {
		return e
	}
	if _, e = r.remote(ctx, s, 4096); e != nil {
		if strings.Contains(e.Error(), "does not exist") {
			return errors.New("서버에 연구 폴더가 없습니다. ‘외부 연동’의 ‘연구 폴더’에서 경로를 확인하세요")
		}
		return unreachable(r.Host, e)
	}
	return nil
}

func unreachable(host string, e error) error {
	return fmt.Errorf("SSH 서버에 연결할 수 없습니다. 터미널에서 ssh %s 접속이 되는지 확인하세요 · %v", host, e)
}

const folderLimit = 1000

// subFolders gives the full name of a folder and the folders in it, for the suggestions of the path field.
// An empty path is the home folder.
func subFolders(ctx context.Context, host, dir string) (Obj, error) {
	if dir == "" {
		dir = "~"
	}
	if len(dir) > 2048 || ctrl.MatchString(dir) {
		return nil, errors.New("폴더 경로를 확인해 주세요")
	}
	closed := errors.New("없거나 열 수 없는 폴더입니다")
	var full string
	names, more, sep := []string{}, false, "/"
	if host == "" {
		sep = string(filepath.Separator)
		if full = filepath.Clean(expandHome(dir)); !filepath.IsAbs(full) {
			return nil, errors.New("이 컴퓨터의 폴더는 전체 경로를 입력하세요")
		}
		entries, e := os.ReadDir(full)
		if e != nil {
			return nil, closed
		}
		for _, x := range entries {
			is := x.IsDir()
			// Windows reports a junction as irregular and not as a link.
			if x.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
				info, e := os.Stat(filepath.Join(full, x.Name()))
				is = e == nil && info.IsDir()
			}
			if is && !ctrl.MatchString(x.Name()) {
				names = append(names, x.Name())
			}
		}
	} else {
		r := &reader{Folder: Folder{Host: host, Path: dir}}
		root, e := r.remoteRoot()
		if e != nil {
			return nil, e
		}
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		out, e := r.remote(ctx, "unset CDPATH; cd -P -- "+root+` || exit 3; printf '%s\0' "$(pwd -P)"; `+
			`for x in * .*; do case $x in .|..) continue;; esac; [ -d "$x" ] && printf '%s\0' "$x"; done | head -c 100000`, 120000)
		if e != nil {
			if strings.Contains(e.Error(), "does not exist") {
				return nil, closed
			}
			return nil, unreachable(host, e)
		}
		// What follows the last NUL is empty, or a name that head cut.
		parts := strings.Split(string(out), "\x00")
		if len(parts) < 2 {
			return nil, closed
		}
		full, more = parts[0], parts[len(parts)-1] != ""
		for _, x := range parts[1 : len(parts)-1] {
			if !ctrl.MatchString(x) {
				names = append(names, x)
			}
		}
	}
	slices.SortFunc(names, func(a, b string) int { return cmp.Compare(strings.ToLower(a), strings.ToLower(b)) })
	if len(names) > folderLimit {
		names, more = names[:folderLimit], true
	}
	return Obj{"path": full, "folders": names, "sep": sep, "more": more}, nil
}

func (r *reader) read(ctx context.Context, p string, start, count int) (string, error) {
	p, e := inside(p)
	if e != nil {
		return "", e
	}
	_, data, e := r.open(ctx, p, fileLimit)
	if e != nil {
		return "", e
	}
	if len(data) > fileLimit {
		return "", errors.New("file is larger than 4 MB; use search_text with this path")
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return "", errors.New("binary file")
	}
	if privateKey.Match(data) {
		return "", errSecret
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	start = max(start, 1)
	if count <= 0 || count > 800 {
		count = 800
	}
	if start > len(lines) {
		return fmt.Sprintf("the file has %d lines", len(lines)), nil
	}
	end := min(start-1+count, len(lines))
	return cut(fmt.Sprintf("lines %d-%d of %d\n%s", start, end, len(lines), strings.Join(lines[start-1:end], "\n"))), nil
}

func findArgs(depth string) string {
	q := []string{}
	for _, d := range skipDirs {
		q = append(q, "-name "+d)
	}
	return `find . ` + depth + ` \( ` + strings.Join(q, " -o ") + ` \) -prune -o`
}

// list gives files and folders down to a few levels, near ones first. Folders end in a slash. With days it
// gives only the files that changed since.
func (r *reader) list(ctx context.Context, p string, days int) (string, error) {
	p, e := inside(p)
	if e != nil {
		return "", e
	}
	var all []string
	if r.Host != "" {
		s, e := r.resolve(p)
		if e != nil {
			return "", e
		}
		// The files next to the folder come first, so that many folders cannot push them out.
		near, far, since, folders := findArgs("-maxdepth 1"), findArgs("-maxdepth 4"), "", ""
		if days > 0 {
			since = fmt.Sprintf(" -mtime -%d", days)
		} else {
			folders = far + ` -type d -print0 | head -c 300000; `
		}
		out, e := r.remote(ctx, s+`; [ "$name" = . ] || exit 4; `+near+` -type f`+since+` -print0 | head -c 100000; printf "\0/\0"; `+folders+
			`printf "\0-\0"; `+far+` -type f`+since+` -print0 | head -c 600000`, 1<<20)
		if e != nil {
			return "", e
		}
		rel, rest, _ := bytes.Cut(out, []byte("\n"))
		slash := ""
		for _, x := range strings.Split(string(rest), "\x00") {
			switch x {
			case "", ".":
				continue
			case "/": // folders follow
				slash = "/"
				continue
			case "-": // files again
				slash = ""
				continue
			}
			if x = path.Join(string(rel), x); !secret(x) && !ctrl.MatchString(x) {
				all = append(all, x+slash)
			}
		}
	} else {
		root, rel, e := r.local(p)
		if e != nil {
			return "", e
		}
		defer root.Close()
		if info, e := root.Stat(rel); e != nil || !info.IsDir() {
			return "", errOutside
		}
		level := []string{rel}
		for depth := 0; depth < 4 && len(all) <= listLimit; depth++ {
			var next []string
			for _, d := range level {
				if ctx.Err() != nil {
					return "", errors.New("this took too long; list a subfolder")
				}
				entries, _ := fs.ReadDir(root.FS(), d)
				for _, x := range entries {
					name := path.Join(d, x.Name())
					switch {
					case secret(name) || ctrl.MatchString(name) || slices.Contains(skipDirs, x.Name()):
					case x.IsDir():
						next = append(next, name)
						if days == 0 {
							all = append(all, name+"/")
						}
					case x.Type().IsRegular(): // links are not followed
						if days > 0 {
							if info, e := x.Info(); e != nil || time.Since(info.ModTime()) > time.Duration(days)*24*time.Hour {
								continue
							}
						}
						all = append(all, name)
					}
				}
			}
			level = next
		}
	}
	// Files stand before the folders beside them.
	slices.SortFunc(all, func(a, b string) int {
		x, y := strings.TrimSuffix(a, "/"), strings.TrimSuffix(b, "/")
		return cmp.Or(strings.Count(x, "/")-strings.Count(y, "/"), len(a)-len(x)-len(b)+len(y), strings.Compare(a, b))
	})
	all = slices.Compact(all)
	if len(all) == 0 {
		return "no files", nil
	}
	if len(all) > listLimit {
		all = append(all[:listLimit], "… (more; list a subfolder)")
	}
	return cut(strings.Join(all, "\n")), nil
}

// search finds a piece of text, ignoring case, and answers path:line: text. The answer says what was
// left out: "no matches" alone would pass for a whole search.
func (r *reader) search(ctx context.Context, query, p string) (string, error) {
	if query == "" || len(query) > 200 || ctrl.MatchString(query) {
		return "", errors.New("give one line of text to search for")
	}
	p, e := inside(p)
	if e != nil {
		return "", e
	}
	var hits []string
	note := "(files of 2 MB or more were not searched; give the path of one to search it)"
	partial := func() { note = "(incomplete: the search was cut off; search a subfolder or a longer text)\n" + note }
	add := func(name, line, text string) {
		if !secret(name) && !ctrl.MatchString(name) && len(hits) <= hitLimit {
			if len(text) > 300 {
				text = strings.ToValidUTF8(text[:300], "") + "…"
			}
			hits = append(hits, name+":"+line+": "+text)
		}
	}
	if r.Host != "" {
		s, e := r.resolve(p)
		if e != nil {
			return "", e
		}
		const most = 400000
		// /dev/null keeps grep from waiting for input when nothing is found. Without timeout, a stopped search
		// would run on over there until it is through.
		out, e := r.remote(ctx, s+fmt.Sprintf(`; k=%d; if [ "$name" = . ]; then echo d; else echo f; k=%d; [ $(wc -c < "$name") -lt $((k*1024-1024)) ] || exit 5; fi; `, findLimit>>10, bigLimit>>10)+
			`t=$(command -v timeout) && t="$t 40"; `+strings.Replace(findArgs(""), "find .", `find "$name"`, 1)+
			fmt.Sprintf(` -type f -size -${k}k -print0 | { $t xargs -0 grep -HnIiF --null -e %s -- /dev/null; [ $? = 124 ] && printf "\0cut"; } | head -c %d`, shellq(query), most), most+4096)
		if e != nil {
			return "", e
		}
		rel, rest, _ := bytes.Cut(out, []byte("\n"))
		kind, rest, _ := bytes.Cut(rest, []byte("\n"))
		if string(kind) == "f" {
			note = ""
		}
		rest, late := bytes.CutSuffix(rest, []byte("\x00cut"))
		if late || len(rest) >= most {
			partial()
		}
		for len(rest) > 0 {
			name, after, ok := bytes.Cut(rest, []byte{0})
			if !ok {
				break
			}
			hit, tail, _ := bytes.Cut(after, []byte("\n"))
			rest = tail
			line, text, _ := strings.Cut(string(hit), ":")
			if string(kind) == "f" { // the one file that was asked for
				add(string(rel), line, text)
			} else {
				add(path.Join(string(rel), string(name)), line, text)
			}
		}
	} else {
		root, rel, e := r.local(p)
		if e != nil {
			return "", e
		}
		defer root.Close()
		limit := int64(findLimit)
		if info, e := root.Stat(rel); e == nil && info.Mode().IsRegular() {
			note, limit = "", bigLimit
			if info.Size() >= limit {
				return "", errBig
			}
		}
		want := bytes.ToLower([]byte(query))
		e = fs.WalkDir(root.FS(), rel, func(name string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil || len(hits) > hitLimit {
				return fs.SkipAll
			}
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if name != rel && (secret(name) || slices.Contains(skipDirs, d.Name())) {
					return fs.SkipDir
				}
				return nil
			}
			info, err := d.Info()
			if err != nil || !info.Mode().IsRegular() || info.Size() >= limit || secret(name) {
				return nil
			}
			data, err := fs.ReadFile(root.FS(), name)
			if err != nil || bytes.IndexByte(data, 0) >= 0 || !bytes.Contains(bytes.ToLower(data), want) {
				return nil
			}
			for i, line := range bytes.Split(data, []byte("\n")) {
				if bytes.Contains(bytes.ToLower(line), want) {
					add(name, fmt.Sprint(i+1), string(line))
				}
			}
			return nil
		})
		if e != nil {
			return "", e
		}
		if ctx.Err() != nil {
			partial()
		}
	}
	if len(hits) == 0 {
		hits = []string{"no matches"}
	}
	if len(hits) > hitLimit {
		hits = append(hits[:hitLimit], "… (more; search a subfolder or a longer text)")
	}
	return strings.TrimSpace(cut(strings.Join(hits, "\n")) + "\n" + note), nil
}

// git runs one read-only Git command in the folder. A repository's settings must not start programs.
func (r *reader) git(ctx context.Context, max int, args ...string) ([]byte, error) {
	args = append([]string{"--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false"}, args...)
	if r.Host != "" {
		root, e := r.remoteRoot()
		if e != nil {
			return nil, e
		}
		q := []string{}
		for _, x := range args {
			q = append(q, shellq(x))
		}
		return r.remote(ctx, "unset CDPATH; cd -P -- "+root+" || exit 3; GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 git "+strings.Join(q, " "), max)
	}
	c := exec.CommandContext(ctx, "git", append([]string{"-C", expandHome(r.Path)}, args...)...)
	c.Env = append(os.Environ(), "GIT_NO_LAZY_FETCH=1", "GIT_TERMINAL_PROMPT=0")
	hideWindow(c)
	return runCapped(c, max)
}

func (r *reader) gitLog(ctx context.Context, p string, count int) (string, error) {
	p, e := inside(p)
	if e != nil {
		return "", e
	}
	if count <= 0 || count > 200 {
		count = 40
	}
	b, e := r.git(ctx, toolOutput+1, "log", "-n", fmt.Sprint(count), "--no-show-signature", "--date=iso-strict", "--pretty=format:%h  %ad  %an  %s", "--", ":(literal)"+p)
	if e != nil {
		return "", e
	}
	if len(b) == 0 {
		return "no commits", nil
	}
	return cut(string(b)), nil
}

var commitHash = regexp.MustCompile(`^[0-9a-fA-F]{4,64}$`)

func (r *reader) gitShow(ctx context.Context, commit string) (string, error) {
	if !commitHash.MatchString(commit) {
		return "", errors.New("give a commit hash from git_log")
	}
	commit += "^{commit}"
	// Ask for the names first, so that the change to a secret file is never printed.
	b, e := r.git(ctx, 1<<20, "show", "--relative", "--no-renames", "--name-only", "-z", "--no-show-signature", "--format=", commit, "--", ".")
	if e != nil {
		return "", e
	}
	paths := []string{}
	left := 0
	for _, x := range strings.Split(string(b), "\x00") {
		x = strings.TrimPrefix(x, "\n")
		if x == "" {
			continue
		}
		if secret(x) || len(paths) == 200 {
			left++
			continue
		}
		paths = append(paths, ":(literal)"+x)
	}
	args := []string{"show", "--relative", "--no-renames", "--no-textconv", "--no-ext-diff", "--no-show-signature", "--no-color", "--submodule=short", "--format=medium", "--stat", "--patch", commit, "--"}
	if len(paths) == 0 {
		args = []string{"show", "-s", "--no-show-signature", "--format=medium", commit, "--"}
	}
	b, e = r.git(ctx, toolOutput+1, append(args, paths...)...)
	if e != nil {
		return "", e
	}
	out := string(b)
	if privateKey.Match(b) {
		return "", errSecret
	}
	if left > 0 {
		out += fmt.Sprintf("\n(%d files left out)", left)
	}
	return cut(out), nil
}
