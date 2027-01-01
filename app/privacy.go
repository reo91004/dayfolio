package main

import (
	"errors"
	"os"
	"path/filepath"
)

// A lock file is visible to independently launched MCP processes. Missing means
// opt-in integrations are available. On a permissions error, keep the lock on.
func personalLocked(root string) bool {
	_, e := os.Stat(filepath.Join(root, ".personal-local"))
	return !os.IsNotExist(e)
}

var lockMessage = errors.New("외부 연동이 잠겨 있습니다. ‘외부 연동’에서 잠금을 풀 수 있습니다")

func personalOutbound(key string, v Request) bool {
	switch key {
	case "daily-draft":
		return v.Op != "create"
	case "connect":
		return v.Where != "google" // signing in there only starts syncing
	case "notion", "notion-search", "slack-channels", "slack-send", "pull", "remote-read", "remote-file":
		return true
	case "git", "backup":
		return v.Remote
	case "folders":
		return v.Host != ""
	case "slack-save":
		return !v.Forget
	case "prefs":
		return v.Token != ""
	}
	return false
}
func (db *Store) setPersonalLock(enabled bool) (Obj, error) {
	if enabled {
		defer db.noting.interrupt()()
	}
	db.extMu.Lock()
	defer db.extMu.Unlock()
	if enabled {
		if e := atom(db.path(".personal-local"), []byte("Dayfolio\n")); e != nil {
			return nil, e
		}
	} else {
		if e := os.Remove(db.path(".personal-local")); e != nil && !os.IsNotExist(e) {
			return nil, e
		}
	}
	return Obj{"localOnly": personalLocked(db.root)}, nil
}
