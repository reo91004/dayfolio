package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// desktopEntry adds Dayfolio to the application menu of the current user.
func desktopEntry() error {
	exe, e := installed()
	if e != nil {
		return e
	}
	data := os.Getenv("XDG_DATA_HOME")
	if data == "" {
		home, e := os.UserHomeDir()
		if e != nil {
			return e
		}
		data = filepath.Join(home, ".local", "share")
	}
	logo, e := assets.ReadFile("web/logo.svg")
	if e != nil {
		return e
	}
	icon := filepath.Join(data, "icons", "hicolor", "scalable", "apps", "dayfolio.svg")
	if e = atom(icon, logo); e != nil {
		return e
	}
	quoted := `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", "$", `\$`, "%", "%%").Replace(exe) + `"`
	entry := "[Desktop Entry]\nType=Application\nName=Dayfolio\nComment=연구 일지\nExec=" + quoted + "\nIcon=" + icon + "\nTerminal=false\nCategories=Office;\n"
	if e = atom(filepath.Join(data, "applications", "dayfolio.desktop"), []byte(entry)); e != nil {
		return e
	}
	fmt.Println("앱 목록에 Dayfolio를 추가했습니다")
	return nil
}

// showWindow is for systems with a window program.
func showWindow() bool { return false }
