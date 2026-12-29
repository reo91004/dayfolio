package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// signing fills in what the app sends instead of the password.
func signing(password string, q HubRequest) HubRequest {
	q.Proof, _ = loginProof(password)
	if q.Op != "login" {
		_ = q.lock(newJournalKey(), password)
	}
	return q
}
func TestPasswordAccounts(t *testing.T) {
	adminToken := id() + id()
	h, e := openHub(t.TempDir(), "Admin", adminToken)
	check(t, e)
	do := func(token string, q HubRequest) (Obj, error) {
		out, _, e := h.apply(q, token, strings.NewReader(""))
		return out, e
	}
	token := id() + id()
	if _, e := do("", signing("long enough", HubRequest{Op: "signup", Nick: "Early", Secret: token})); e != errClosed {
		t.Fatal("an invitation-only server accepted a new account", e)
	}
	_, e = do(adminToken, HubRequest{Op: "signups", Mode: "on"})
	check(t, e)
	out, e := do("", signing("correct horse", HubRequest{Op: "signup", Nick: "Jisu", Secret: token}))
	check(t, e)
	me := out["me"].(string)
	for _, q := range []HubRequest{
		signing("another one", HubRequest{Op: "signup", Nick: "JISU", Secret: id() + id()}),
		signing("1234567", HubRequest{Op: "signup", Nick: "Short", Secret: id() + id()}),
		signing("", HubRequest{Op: "login", Nick: "Admin", Secret: id() + id()}),
		signing("correct horse", HubRequest{Op: "login", Nick: "Nobody", Secret: id() + id()}),
		signing("without a token", HubRequest{Op: "password"}),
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
			if _, e := do(token, HubRequest{Op: "recover", Peer: k}); e == nil {
				t.Fatal("a member issued a login code for the administrator")
			}
		}
	}
	if _, e := do(token, signing("for another account", HubRequest{Op: "password", Peer: "someone-else"})); e == nil {
		t.Fatal("changed the password of an account the window did not show")
	}
	// One member cannot fill the index that everyone needs for signing in.
	made, e := do(token, HubRequest{Op: "create", Name: "Room", Mode: "study"})
	check(t, e)
	for i := 0; ; i++ {
		_, e = do(token, HubRequest{Op: "publish", Room: made["opened"].(string), Date: sample, Text: strings.Repeat("a", 60000)})
		if e != nil {
			break
		}
		if i > memberLimit/60000 {
			t.Fatal("posts are not limited")
		}
	}
	// Over the limit, dates can still be taken back but not added.
	h.Lock()
	me = h.db.Tokens[digest(token)]
	p := h.db.People[me]
	for i := range 6000 {
		p.Days = append(p.Days, time.Unix(int64(i)*86400, 0).UTC().Format("2006-01-02"))
	}
	h.db.People[me] = p
	h.Unlock()
	if h.db.weight(me) <= memberLimit {
		t.Fatal("the account is not over the limit")
	}
	if _, e = do(token, HubRequest{Op: "days", Days: append(slices.Clone(p.Days), sample)}); e == nil {
		t.Fatal("content grew past the limit")
	}
	_, e = do(token, HubRequest{Op: "days", Days: p.Days[:5999]})
	check(t, e)
	if _, e := do(token, HubRequest{Op: "signups", Mode: "off"}); e == nil {
		t.Fatal("a member closed sign-up")
	}
	_, e = do(adminToken, HubRequest{Op: "signups", Mode: "off"})
	check(t, e)
	if _, e := do("", signing("long enough", HubRequest{Op: "signup", Nick: "Late", Secret: id() + id()})); e != errClosed {
		t.Fatal(e)
	}
	// Ten wrong guesses block the account even for the right password. Signed-in devices keep working.
	for range 10 {
		if _, e := do("", signing("wrong guess", HubRequest{Op: "login", Nick: "Jisu", Secret: id() + id()})); e == nil {
			t.Fatal("wrong password accepted")
		}
	}
	if _, e := do("", signing("correct horse", HubRequest{Op: "login", Nick: "Jisu", Secret: id() + id()})); e == nil {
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

func TestOutsideUploadsLeaveServerReachable(t *testing.T) {
	token := id() + id()
	h, e := openHub(t.TempDir(), "Admin", token)
	check(t, e)
	made, _, e := h.apply(HubRequest{Op: "create", Name: "Room", Mode: "study"}, token, nil)
	check(t, e)
	gate := &relayGate{h: h, host: "study.example.org", slots: make(chan struct{}, 8)}
	send := func(handler http.Handler, q HubRequest, rest io.Reader, size int64) int {
		b, _ := json.Marshal(q)
		r := httptest.NewRequest("POST", "https://study.example.org/dayfolio/v1", io.MultiReader(bytes.NewReader(b), rest))
		r.RemoteAddr = "127.0.0.1:1"
		r.TLS = &tls.ConnectionState{ServerName: "study.example.org"}
		r.ContentLength = int64(len(b)) + size
		r.Header.Set("Content-Type", "application/octet-stream")
		r.Header.Set("Dayfolio-Meta", strconv.Itoa(len(b)))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Code
	}
	stalled, release := io.Pipe()
	var wait sync.WaitGroup
	for range cap(gate.slots) {
		wait.Add(1)
		go func() {
			defer wait.Done()
			send(gate, HubRequest{Op: "publish", Room: made["opened"].(string), Date: sample, Files: []File{{Name: "a.txt", Kind: "note", Size: 1, SHA: digest("a")}}}, stalled, 1)
		}()
	}
	for i := 0; len(gate.slots) < cap(gate.slots); i++ {
		if i > 500 {
			t.Fatal("uploads did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if send(gate, HubRequest{Op: "get"}, strings.NewReader(""), 0) != 429 {
		t.Fatal("outside requests are not limited")
	}
	if send(h, HubRequest{Op: "get"}, strings.NewReader(""), 0) != 200 {
		t.Fatal("outside uploads blocked the server's own network")
	}
	release.Close()
	wait.Wait()
}

func TestStalledUploadGivesItsPlaceBack(t *testing.T) {
	old := hubIdle
	hubIdle = 200 * time.Millisecond
	defer func() { hubIdle = old }()
	token := id() + id()
	h, e := openHub(t.TempDir(), "Admin", token)
	check(t, e)
	made, _, e := h.apply(HubRequest{Op: "create", Name: "Room", Mode: "study"}, token, nil)
	check(t, e)
	srv := httptest.NewServer(h)
	defer srv.Close()
	c, e := net.Dial("tcp", srv.Listener.Addr().String())
	check(t, e)
	defer c.Close()
	b, _ := json.Marshal(HubRequest{Op: "publish", Room: made["opened"].(string), Date: sample, Files: []File{{Name: "a.txt", Kind: "note", Size: 100 << 20, SHA: digest("a")}}})
	fmt.Fprintf(c, "POST /dayfolio/v1 HTTP/1.1\r\nHost: x\r\nContent-Type: application/octet-stream\r\nDayfolio-Meta: %d\r\nAuthorization: Bearer %s\r\nContent-Length: %d\r\n\r\n%s", len(b), token, len(b)+100<<20, b)
	c.SetReadDeadline(time.Now().Add(10 * time.Second))
	if _, e = io.ReadAll(c); e != nil {
		t.Fatal("the server still waits for an upload that stopped", e)
	}
	if len(h.slots) != 0 {
		t.Fatal("place not given back")
	}
}
