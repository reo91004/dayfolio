package main

import (
	"errors"
	"os"
	"path/filepath"
)

func desktopEntry() error { return errors.New("이 명령은 Linux에서만 사용합니다") }

// showWindow starts the desktop app this program belongs to.
func showWindow() bool {
	app, e := installed()
	if e != nil {
		return false
	}
	if _, e = os.Stat(filepath.Join(app, "Contents", "MacOS", "DayfolioApp")); e != nil {
		return false
	}
	return start("/usr/bin/open", app) == nil
}
