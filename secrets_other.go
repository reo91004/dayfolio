//go:build !darwin && !windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Tokens go to the Secret Service through secret-tool. Without a working one they are kept in a
// file only this account can read, and the window says so.

func secretTool(input string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "secret-tool", args...)
	cmd.Stdin = strings.NewReader(input)
	out, e := cmd.Output()
	return string(out), e
}

var secretSave, secretLoad, secretDelete = serviceSave, serviceLoad, serviceDelete

func secretFile(root, name string) string { return filepath.Join(root, "secret-"+name) }

func serviceSave(root, name, value string) (bool, error) {
	if _, e := secretTool(value, "store", "--label=Dayfolio", "application", "dayfolio", "account", name+" "+root); e == nil {
		if e = os.Remove(secretFile(root, name)); e != nil && !os.IsNotExist(e) {
			return false, e
		}
		return false, nil
	}
	return true, atom(secretFile(root, name), []byte(value)) // atom creates the file with mode 0600
}

func serviceLoad(root, name string) (string, error) {
	b, e := os.ReadFile(secretFile(root, name))
	if !os.IsNotExist(e) {
		return string(b), e
	}
	return secretTool("", "lookup", "application", "dayfolio", "account", name+" "+root)
}

func serviceDelete(root, name string) error {
	// Without secret-tool there is nothing stored there to clear.
	if _, e := exec.LookPath("secret-tool"); e == nil {
		secretTool("", "clear", "application", "dayfolio", "account", name+" "+root)
	}
	if e := os.Remove(secretFile(root, name)); e != nil && !os.IsNotExist(e) {
		return e
	}
	return nil
}
