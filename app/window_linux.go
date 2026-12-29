package main

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// windowProgram is linux/window.c, compiled. Only a release build (-tags window) carries it;
// without it the app opens in the default browser.
var windowProgram []byte

// showWindow replaces this process with the window program, which starts this one with --shell.
// It returns only when the app should open in the browser instead: a copy that updated itself from
// a browser version must not lock its user out for lack of a library.
func showWindow(root string) bool {
	if windowProgram == nil {
		return false
	}
	text := execWindow(root).Error() + "\n\n지금은 웹 브라우저로 엽니다."
	log.Print(text)
	// Started from the application menu there is no terminal to read.
	if _, missing := exec.LookPath("zenity"); missing == nil {
		exec.Command("zenity", "--error", "--no-markup", "--title=Dayfolio", "--width=420", "--text="+text).Run()
	} else {
		exec.Command("notify-send", "Dayfolio", text).Run()
	}
	return false
}

// The program stays one file, so the window program is written out again whenever it differs.
func execWindow(root string) error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	cache, e := os.UserCacheDir()
	if e != nil {
		return e
	}
	program := filepath.Join(cache, "dayfolio", "window")
	if old, _ := os.ReadFile(program); !bytes.Equal(old, windowProgram) {
		if e = atom(program, windowProgram); e != nil {
			return e
		}
	}
	if e = os.Chmod(program, 0700); e != nil {
		return e
	}
	logo, e := assets.ReadFile("web/logo.svg")
	if e != nil {
		return e
	}
	icon := filepath.Join(cache, "dayfolio", "dayfolio.svg")
	if e = atom(icon, logo); e != nil {
		return e
	}
	if out, e := exec.Command(program, "--check").CombinedOutput(); e != nil {
		if bytes.Contains(out, []byte("error while loading shared libraries")) {
			return errors.New("Dayfolio 창을 열려면 WebKitGTK가 필요합니다. 터미널에서 다음 명령을 실행한 뒤 다시 여세요.\n\nsudo apt install libwebkit2gtk-4.1-0")
		}
		return fmt.Errorf("Dayfolio 창을 열지 못했습니다. %s%w", out, e)
	}
	if e = os.MkdirAll(root, 0700); e != nil {
		return e
	}
	return syscall.Exec(program, []string{program, exe, root, icon}, os.Environ())
}
