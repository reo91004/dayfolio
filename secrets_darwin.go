package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

// Tokens go to the login Keychain. The interactive mode of /usr/bin/security reads the command from
// its input, so a secret never appears in the process list.

var secretSave, secretLoad, secretDelete = keychainSave, keychainLoad, keychainDelete

// keychainFile is empty for the login Keychain. The test uses a temporary one.
var keychainFile = ""

func securityArgs(command, name, root string, more ...string) []string {
	args := append([]string{command, "-s", "Dayfolio", "-a", keychainAccount(root, name)}, more...)
	if keychainFile != "" {
		args = append(args, keychainFile)
	}
	return args
}

func keychainAccount(root, name string) string { return name + " " + root }

func keychainSave(root, name, value string) (bool, error) {
	quote := func(s string) string { return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"` }
	line := "add-generic-password -U -s Dayfolio -a " + quote(keychainAccount(root, name)) + " -w " + base64.StdEncoding.EncodeToString([]byte(value))
	if keychainFile != "" {
		line += " " + quote(keychainFile)
	}
	line += "\n"
	// security reads lines of at most 4096 bytes and would run a longer one in pieces.
	if len(line) > 4000 || strings.ContainsAny(root, "\r\n") {
		return false, errors.New("Keychain에 저장하기에는 너무 깁니다")
	}
	cmd := exec.Command("/usr/bin/security", "-i")
	cmd.Stdin = strings.NewReader(line)
	if e := cmd.Run(); e != nil {
		return false, fmt.Errorf("Keychain 저장 실패 (%w)", e)
	}
	// Interactive mode reports success even when a command failed.
	if got, e := keychainLoad(root, name); e != nil || got != value {
		return false, errors.New("Keychain에 저장되지 않았습니다")
	}
	return false, nil
}

func keychainLoad(root, name string) (string, error) {
	var out bytes.Buffer
	cmd := exec.Command("/usr/bin/security", securityArgs("find-generic-password", name, root, "-w")...)
	cmd.Stdout = &out
	if e := cmd.Run(); e != nil {
		return "", fmt.Errorf("Keychain 읽기 실패 (%w)", e)
	}
	b, e := base64.StdEncoding.DecodeString(strings.TrimSpace(out.String()))
	return string(b), e
}

func keychainDelete(root, name string) error {
	e := exec.Command("/usr/bin/security", securityArgs("delete-generic-password", name, root)...).Run()
	var exit *exec.ExitError
	if errors.As(e, &exit) && exit.ExitCode() == 44 { // already gone
		return nil
	}
	return e
}
