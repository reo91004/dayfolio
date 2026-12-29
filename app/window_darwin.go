package main

import (
	"os"
	"path/filepath"
)

// showWindow starts the desktop app this program belongs to.
func showWindow(string) bool {
	app, e := installed()
	if e != nil {
		return false
	}
	if _, e = os.Stat(filepath.Join(app, "Contents", "MacOS", "DayfolioApp")); e != nil {
		return false
	}
	return start("/usr/bin/open", app) == nil
}
