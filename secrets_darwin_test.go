package main

import (
	"os/exec"
	"strings"
	"testing"
)

// A real round trip through /usr/bin/security with a clearly named item in a temporary keychain,
// so it also runs where the login keychain is locked, as over SSH.
func TestKeychainRoundTrip(t *testing.T) {
	keychainFile = t.TempDir() + "/dayfolio-test.keychain-db"
	check(t, exec.Command("/usr/bin/security", "create-keychain", "-p", "test", keychainFile).Run())
	t.Cleanup(func() {
		check(t, exec.Command("/usr/bin/security", "delete-keychain", keychainFile).Run())
		keychainFile = ""
	})
	root, name := t.TempDir()+`/Dayfolio 테스트 "keychain" \ dir`, "dayfolio-test-item"
	t.Cleanup(func() { check(t, keychainDelete(root, name)) })
	for _, value := range []string{`{"access":"test \"quoted\" 값"}`, strings.Repeat("r", 2500)} {
		_, e := keychainSave(root, name, value)
		check(t, e)
		got, e := keychainLoad(root, name)
		check(t, e)
		if got != value {
			t.Fatal("round trip changed the value")
		}
	}
	if _, e := keychainSave(root, name, strings.Repeat("r", 4000)); e == nil {
		t.Fatal("a value security would cut was accepted")
	}
	check(t, keychainDelete(root, name))
	if _, e := keychainLoad(root, name); e == nil {
		t.Fatal("item was not deleted")
	}
}
