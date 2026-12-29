package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestPasswordAccounts(t *testing.T) {
	adminToken := id() + id()
	h, e := openHub(t.TempDir(), "Admin", adminToken)
	check(t, e)
	do := func(token string, q HubRequest) (Obj, error) {
		out, _, e := h.apply(q, token, strings.NewReader(""))
		return out, e
	}
	token := id() + id()
	out, e := do("", HubRequest{Op: "signup", Nick: "Jisu", Password: "correct horse", Secret: token})
	check(t, e)
	me := out["me"].(string)
	for _, q := range []HubRequest{
		{Op: "signup", Nick: "JISU", Password: "another one", Secret: id() + id()},
		{Op: "signup", Nick: "Short", Password: "1234567", Secret: id() + id()},
		{Op: "login", Nick: "Admin", Password: "", Secret: id() + id()},
		{Op: "login", Nick: "Nobody", Password: "correct horse", Secret: id() + id()},
		{Op: "password", Password: "without a token"},
	} {
		if _, e := do("", q); e == nil {
			t.Fatal("accepted", q.Op, q.Nick)
		}
	}
	// Members never receive password data and cannot act as an administrator.
	b, _ := json.Marshal(out)
	if bytes.Contains(b, []byte("Salt")) || bytes.Contains(b, []byte("Rounds")) {
		t.Fatal("password record sent to a member")
	}
	admin := out["people"].(map[string]Member)
	for k := range admin {
		if k != me {
			if _, e := do(token, HubRequest{Op: "pair", Peer: k}); e == nil {
				t.Fatal("a member issued a login code for the administrator")
			}
		}
	}
	if _, e := do(token, HubRequest{Op: "signups", Mode: "off"}); e == nil {
		t.Fatal("a member closed sign-up")
	}
	_, e = do(adminToken, HubRequest{Op: "signups", Mode: "off"})
	check(t, e)
	if _, e := do("", HubRequest{Op: "signup", Nick: "Late", Password: "long enough", Secret: id() + id()}); e != errClosed {
		t.Fatal(e)
	}
	// Ten wrong guesses block the account even for the right password. Signed-in devices keep working.
	for range 10 {
		if _, e := do("", HubRequest{Op: "login", Nick: "Jisu", Password: "wrong guess", Secret: id() + id()}); e == nil {
			t.Fatal("wrong password accepted")
		}
	}
	if _, e := do("", HubRequest{Op: "login", Nick: "Jisu", Password: "correct horse", Secret: id() + id()}); e == nil {
		t.Fatal("guessing is not limited")
	}
	_, e = do(token, HubRequest{Op: "get"})
	check(t, e)
	_, e = do(adminToken, HubRequest{Op: "revoke", Peer: me})
	check(t, e)
	if len(h.db.Passwords) != 0 {
		t.Fatal("a removed member can still sign in")
	}
}
