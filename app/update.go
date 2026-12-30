package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// version is the only place to bump. release.py and the release workflow read it.
var version = "1.9.0"

// Variables so a test build can point at a local server with -ldflags -X.
var updateAPI = "https://api.github.com/repos/reo91004/dayfolio/releases/latest"

const maxUpdate = 256 << 20

var releaseRE = regexp.MustCompile(`^([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})$`)
var errRestart = errors.New("restart")
var errNewWindow = errors.New("the desktop window restarts the app")

type Release struct {
	Tag    string `json:"tag_name"`
	Page   string `json:"html_url"`
	Assets []struct {
		Name   string `json:"name"`
		URL    string `json:"browser_download_url"`
		Digest string `json:"digest"`
		Size   int64  `json:"size"`
	} `json:"assets"`
}

func (r Release) number() string { return strings.TrimPrefix(r.Tag, "v") }

// newer compares three-part release numbers. Anything else, such as a beta tag, is not offered.
func newer(a, b string) bool {
	x, y := releaseRE.FindStringSubmatch(a), releaseRE.FindStringSubmatch(b)
	if x == nil || y == nil {
		return false
	}
	for i := 1; i < 4; i++ {
		m, _ := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		if m != n {
			return m > n
		}
	}
	return false
}
func updateAsset() string {
	switch runtime.GOOS {
	case "darwin":
		return "Dayfolio-mac.zip"
	case "windows":
		return "Dayfolio-windows.exe"
	}
	return "Dayfolio-linux-" + runtime.GOARCH
}

// The request carries no account, journal or device information.
func latestRelease(ctx context.Context) (Release, error) {
	var r Release
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, e := http.NewRequestWithContext(ctx, "GET", updateAPI, nil)
	if e != nil {
		return r, e
	}
	req.Header.Set("User-Agent", "Dayfolio")
	res, e := http.DefaultClient.Do(req)
	if e != nil {
		return r, errors.New("업데이트 서버에 연결하지 못했습니다")
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		return r, nil
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&r) != nil {
		return r, fmt.Errorf("업데이트 정보를 읽지 못했습니다 (%d)", res.StatusCode)
	}
	return r, nil
}

// installed returns what an update replaces: the .app bundle on macOS, the program file elsewhere.
func installed() (string, error) {
	exe, e := os.Executable()
	if e == nil {
		exe, e = filepath.EvalSymlinks(exe)
	}
	if e != nil || runtime.GOOS != "darwin" {
		return exe, e
	}
	app := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	if filepath.Ext(app) != ".app" {
		return "", errors.New("앱으로 설치한 Dayfolio만 업데이트할 수 있습니다")
	}
	return app, nil
}
func fetchUpdate(ctx context.Context, r Release, dst string) error {
	for _, a := range r.Assets {
		if a.Name != updateAsset() {
			continue
		}
		want, ok := strings.CutPrefix(a.Digest, "sha256:")
		if !ok || !hashRE.MatchString(want) || a.Size > maxUpdate {
			return errors.New("업데이트 파일을 검증할 수 없습니다")
		}
		req, e := http.NewRequestWithContext(ctx, "GET", a.URL, nil)
		if e != nil {
			return e
		}
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			return errors.New("업데이트를 내려받지 못했습니다")
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return fmt.Errorf("업데이트를 내려받지 못했습니다 (%d)", res.StatusCode)
		}
		_, got, e := writeBlob(dst, res.Body, a.Size)
		if e != nil || got != want {
			return errors.New("내려받은 업데이트가 손상되었습니다. 다시 시도하세요")
		}
		return nil
	}
	return errors.New("이 운영체제용 업데이트 파일이 없습니다")
}

// swap keeps the old copy until the new one is in place. A running program can be
// renamed on every supported system, including Windows, but not overwritten.
func swap(target, fresh, old string) error {
	if e := os.Rename(target, old); e != nil {
		return e
	}
	if e := os.Rename(fresh, target); e != nil {
		return errors.Join(e, os.Rename(old, target))
	}
	return nil
}

// replace puts fresh where target is. Of a Mac app only Contents is exchanged: the Dock follows the bundle
// folder itself, so a new folder can leave a pinned icon behind on the removed one. A Mac that refuses to
// change the inside of an app still gets the whole folder replaced.
func replace(target, fresh, old string) error {
	if filepath.Ext(target) == ".app" && swap(filepath.Join(target, "Contents"), filepath.Join(fresh, "Contents"), old) == nil {
		return nil
	}
	return swap(target, fresh, old+".app")
}

const updateTemp = ".dayfolio-update-"

func install(ctx context.Context, r Release) error {
	target, e := installed()
	if e != nil {
		return e
	}
	tmp, e := os.MkdirTemp(filepath.Dir(target), updateTemp)
	if e != nil {
		return fmt.Errorf("설치 폴더에 쓸 수 없습니다. 새 버전을 직접 설치하세요. %s", r.Page)
	}
	// On Windows the old program is still running here; cleanUpdates removes it at the next start.
	defer os.RemoveAll(tmp)
	fresh := filepath.Join(tmp, "new.exe")
	if e = fetchUpdate(ctx, r, fresh); e != nil {
		return e
	}
	bin := fresh
	if runtime.GOOS == "darwin" {
		if out, e := exec.Command("/usr/bin/ditto", "-x", "-k", fresh, tmp).CombinedOutput(); e != nil {
			return fmt.Errorf("업데이트 압축을 풀지 못했습니다. %s", out)
		}
		fresh = filepath.Join(tmp, "Dayfolio.app")
		bin = filepath.Join(fresh, "Contents", "MacOS", "Dayfolio")
	} else if e = os.Chmod(fresh, 0755); e != nil {
		return e
	}
	// Prove the new program starts on this computer before replacing the working one.
	probe := exec.CommandContext(ctx, bin, "version")
	hideWindow(probe)
	if out, e := probe.Output(); e != nil || strings.TrimSpace(string(out)) != r.number() {
		return errors.New("새 버전을 이 컴퓨터에서 실행할 수 없어 기존 버전을 유지합니다")
	}
	if e = replace(target, fresh, filepath.Join(tmp, "old")); e != nil {
		return fmt.Errorf("앱을 교체하지 못했습니다. 새 버전을 직접 설치하세요. %s", r.Page)
	}
	return nil
}
func cleanUpdates() {
	if target, e := installed(); e == nil {
		old, _ := filepath.Glob(filepath.Join(filepath.Dir(target), updateTemp+"*"))
		for _, p := range old {
			os.RemoveAll(p)
		}
	}
}

// updateNow installs a newer release and reports whether the program was replaced.
func updateNow(ctx context.Context) (string, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	r, e := latestRelease(ctx)
	if e != nil || !newer(r.number(), version) {
		return version, false, e
	}
	return r.number(), true, install(ctx, r)
}
func (a *App) update(ctx context.Context, v Request) (Obj, error) {
	if !v.Write {
		if v.Auto {
			// Another window may have turned the notice off.
			a.Lock()
			off := a.p.NoUpdateCheck
			a.Unlock()
			if off {
				return Obj{"version": version, "available": false}, nil
			}
		}
		r, e := latestRelease(ctx)
		return Obj{"version": version, "latest": r.number(), "page": r.Page, "available": newer(r.number(), version)}, e
	}
	a.clients.Lock()
	open := len(a.windows)
	a.clients.Unlock()
	if open > 1 {
		return nil, errors.New("Dayfolio 창이 여러 개 열려 있습니다. 다른 창을 닫은 뒤 업데이트하세요")
	}
	if !a.updating.TryLock() {
		return nil, errors.New("업데이트를 설치하고 있습니다")
	}
	defer a.updating.Unlock()
	number, done, e := updateNow(ctx)
	if e != nil {
		return nil, e
	}
	if done {
		// A second request after this one finds no reader and needs none.
		select {
		case a.restart <- struct{}{}:
		default:
		}
	}
	return Obj{"version": number, "restarting": done}, nil
}
func updateCLI() error {
	v, done, e := updateNow(context.Background())
	if e != nil {
		return e
	}
	if done {
		fmt.Println("Dayfolio " + v + " 설치 완료 · 실행 중인 Dayfolio는 다시 시작하세요")
	} else {
		fmt.Println("Dayfolio " + v + " · 최신 버전입니다")
	}
	return nil
}
