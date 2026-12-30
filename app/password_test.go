package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	out, e := do("", signing("correct horse", HubRequest{Op: "signup", Nick: "Jisu", Secret: token, Waits: true}))
	check(t, e)
	me := out["me"].(string)
	_, e = do(adminToken, HubRequest{Op: "approve", Peer: me})
	check(t, e)
	out, e = do(token, HubRequest{Op: "get"})
	check(t, e)
	for _, q := range []HubRequest{
		signing("another one", HubRequest{Op: "signup", Nick: "JISU", Secret: id() + id()}),
		signing("", HubRequest{Op: "signup", Nick: "Empty", Secret: id() + id()}),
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

type unread struct{ t *testing.T }

func (u unread) Read([]byte) (int, error) {
	u.t.Error("the body of a waiting account was read")
	return 0, io.EOF
}

func TestSignupApproval(t *testing.T) {
	root, adminToken := t.TempDir(), id()+id()
	h, e := openHub(root, "Admin", adminToken)
	check(t, e)
	do := func(token string, q HubRequest) (Obj, error) {
		out, _, e := h.apply(q, token, strings.NewReader(""))
		return out, e
	}
	ask := func(nick string) (string, string) {
		token := id() + id()
		out, e := do("", signing("pw", HubRequest{Op: "signup", Nick: nick, Secret: token, Waits: true}))
		check(t, e)
		return token, out["me"].(string)
	}
	// A server saved as open before approval existed asks for it after the update.
	h.db.Open = true
	check(t, h.persist(h.db, maxHubJSON))
	h, e = openHub(root, "Admin", adminToken)
	check(t, e)
	made, e := do(adminToken, HubRequest{Op: "create", Name: "Room", Mode: "study"})
	check(t, e)
	admin, room := made["me"].(string), made["opened"].(string)
	invite, e := do(adminToken, HubRequest{Op: "invite"})
	check(t, e)
	member := id() + id()
	joined, e := do("", HubRequest{Op: "join", Nick: "Invited", Secret: member, Invite: invite["invite"].(string)})
	check(t, e)
	if joined["waiting"] != nil {
		t.Fatal("an invitation waits for approval")
	}

	token, me := ask("Newcomer")
	for _, op := range []string{"journal", "journal-put", "journal-file", "journal-file-put", "journal-drop", "journal-clear", "publish", "download", "password", "signups", "approve", "refuse", "revoke", "nickname", "invite", "pair", "recover", "cancel-invites", "friend", "unfriend", "days", "create", "add", "kick", "leave", "remove", "probe", "anything"} {
		q := signing("pw", HubRequest{Op: op, Room: room, Peer: me, Date: sample, Text: "x", Name: "n", Mode: "study", Nick: "Other", Files: []File{{Name: "a.txt", Kind: "note", Size: 1, SHA: digest("a")}}})
		if _, _, e := h.apply(q, token, unread{t}); e != errWaiting {
			t.Fatal(op, e)
		}
	}
	if _, e := os.Stat(filepath.Join(root, "journals")); !os.IsNotExist(e) {
		t.Fatal("a file was written")
	}
	own, e := do(token, HubRequest{Op: "get"})
	check(t, e)
	for k := range own {
		if !slices.Contains([]string{"me", "waiting", "nick", "external", "address"}, k) {
			t.Fatal("a waiting account sees", k)
		}
	}
	for _, q := range []HubRequest{{Op: "friend", Peer: me}, {Op: "add", Room: room, Peer: me}, {Op: "recover", Peer: me}, {Op: "revoke", Peer: me}, {Op: "create", Name: "n", Mode: "study", Peer: me}} {
		if _, e := do(adminToken, q); e == nil {
			t.Fatal("treated as a member", q.Op)
		}
	}
	seen := func(token string) (string, []Member) {
		out, e := do(token, HubRequest{Op: "get"})
		check(t, e)
		b, _ := json.Marshal(out)
		requests, _ := out["requests"].([]Member)
		return string(b), requests
	}
	if b, _ := seen(member); strings.Contains(b, me) || strings.Contains(b, "Newcomer") {
		t.Fatal("a member sees the request", b)
	}
	if _, requests := seen(adminToken); len(requests) != 1 || requests[0].ID != me || requests[0].Waiting == 0 {
		t.Fatal(requests)
	}
	if _, e := do(member, HubRequest{Op: "approve", Peer: me}); e != errAccess {
		t.Fatal("a member approved", e)
	}
	if _, e := do("", signing("pw", HubRequest{Op: "signup", Nick: "newcomer", Secret: id() + id(), Waits: true})); e != errName {
		t.Fatal("the nickname is not reserved", e)
	}
	// An app from before the approval gets the reason as its error and no token.
	old := id() + id()
	if _, e := do("", signing("pw", HubRequest{Op: "signup", Nick: "Old", Secret: old})); e != errAsked {
		t.Fatal(e)
	}
	if _, e := do("", signing("pw", HubRequest{Op: "login", Nick: "Old", Secret: old})); e != errWaiting {
		t.Fatal(e)
	}
	if h.db.Tokens[digest(old)] != "" {
		t.Fatal("an old app holds a token of a waiting account")
	}
	again := id() + id()
	out, e := do("", signing("pw", HubRequest{Op: "login", Nick: "Newcomer", Secret: again, Waits: true}))
	check(t, e)
	if out["waiting"] != true || out["key"] == nil {
		t.Fatal(out)
	}

	_, e = do(adminToken, HubRequest{Op: "approve", Peer: me})
	check(t, e)
	for _, tk := range []string{token, again} {
		out, e = do(tk, HubRequest{Op: "get"})
		check(t, e)
		if out["waiting"] != nil || out["people"].(map[string]Member)[admin].ID == "" {
			t.Fatal("approval did not open the server", out)
		}
	}
	_, e = do(token, HubRequest{Op: "journal"})
	check(t, e)

	withdrawn, gone := ask("Leaver")
	_, e = do(withdrawn, HubRequest{Op: "signout"})
	check(t, e)
	refused, no := ask("Refused")
	_, e = do(adminToken, HubRequest{Op: "refuse", Peer: no})
	check(t, e)
	for k, tk := range map[string]string{gone: withdrawn, no: refused} {
		if h.db.People[k].ID != "" || len(h.db.Passwords[k].Key) != 0 || h.db.Tokens[digest(tk)] != "" {
			t.Fatal("the account stayed")
		}
	}

	// At most fifty wait. Old requests vanish when something is saved.
	_, late := ask("Late")
	for i := 0; !h.db.full(); i++ {
		k := fmt.Sprint("w", i)
		h.db.People[k] = Member{ID: k, Nick: k, Waiting: time.Now().Unix()}
	}
	if _, e := do("", signing("pw", HubRequest{Op: "signup", Nick: "Overflow", Secret: id() + id(), Waits: true})); e != errFull {
		t.Fatal(e)
	}
	p := h.db.People[late]
	p.Waiting -= requestAge + 1
	h.db.People[late] = p
	_, e = do(adminToken, HubRequest{Op: "signups", Mode: "off"})
	check(t, e)
	if h.db.People[late].ID != "" || h.db.Passwords[late].Rounds != 0 || h.db.People[me].ID == "" {
		t.Fatal("expiry")
	}
}

func TestServerAdministration(t *testing.T) {
	root, hostToken := t.TempDir(), id()+id()
	h, e := openHub(root, "Server", hostToken)
	check(t, e)
	do := func(token string, q HubRequest) (Obj, error) {
		out, _, e := h.apply(q, token, strings.NewReader(""))
		return out, e
	}
	must := func(token string, q HubRequest) Obj {
		t.Helper()
		out, e := do(token, q)
		check(t, e)
		return out
	}
	join := func(nick, code string) (string, string) {
		token := id() + id()
		return token, must("", HubRequest{Op: "join", Nick: nick, Secret: token, Invite: code})["me"].(string)
	}
	host := must(hostToken, HubRequest{Op: "get"})["me"].(string)
	mine, me := join("Owner", must(hostToken, HubRequest{Op: "invite"})["invite"].(string))
	// An access code carries no secret, and nothing opens without one.
	if _, e := do("", HubRequest{Op: "join", Nick: "Nobody", Secret: id() + id()}); e == nil {
		t.Fatal("joined with an access code alone")
	}
	for _, q := range []HubRequest{{Op: "access"}, {Op: "rename", Name: "x"}, {Op: "admin", Peer: me, Mode: "on"}, {Op: "inviter", Peer: me, Mode: "on"}, {Op: "invite"}} {
		if _, e := do(mine, q); e == nil {
			t.Fatal("a member did", q.Op)
		}
	}
	// Owning a room is no permission to bring in new users, and the permission is none for others' rooms.
	own := must(mine, HubRequest{Op: "create", Name: "Own", Mode: "study"})["opened"].(string)
	other := must(hostToken, HubRequest{Op: "create", Name: "Other", Mode: "study"})["opened"].(string)
	if _, e := do(mine, HubRequest{Op: "invite", Room: own}); e != errInviter {
		t.Fatal(e)
	}
	must(hostToken, HubRequest{Op: "inviter", Peer: me, Mode: "on"})
	must(mine, HubRequest{Op: "invite", Room: own})
	code := must(mine, HubRequest{Op: "invite"})["invite"].(string)
	if _, e := do(mine, HubRequest{Op: "invite", Room: other}); e != errAccess {
		t.Fatal(e)
	}
	must(hostToken, HubRequest{Op: "inviter", Peer: me, Mode: "off"})
	if _, e := do("", HubRequest{Op: "join", Nick: "Guest", Secret: id() + id(), Invite: code}); e == nil {
		t.Fatal("a code outlived the permission")
	}
	// The server computer gives its owner's daily account the role.
	must(hostToken, HubRequest{Op: "admin", Peer: me, Mode: "on"})
	out := must(mine, HubRequest{Op: "get"})
	if !out["people"].(map[string]Member)[me].Admin || out["devices"].(map[string]int)[host] != 1 || out["host"] != host {
		t.Fatal(out)
	}
	must(mine, HubRequest{Op: "access"})
	must(mine, HubRequest{Op: "signups", Mode: "on"})
	must(mine, HubRequest{Op: "journal"})
	if must(mine, HubRequest{Op: "get"})["journals"].(map[string]int64)[me] == 0 {
		t.Fatal("journal size")
	}
	for _, q := range []HubRequest{{Op: "admin", Peer: host, Mode: "off"}, {Op: "revoke", Peer: host}} {
		if _, e := do(mine, q); e == nil {
			t.Fatal("the server computer lost its place", q.Op)
		}
	}
	if _, e := do(hostToken, HubRequest{Op: "signout"}); e != errAccess {
		t.Fatal("the server's own access was removed", e)
	}
	name := strings.Repeat("가", 40)
	if must(mine, HubRequest{Op: "rename", Name: " " + name + " "})["name"] != name {
		t.Fatal("name")
	}
	for _, bad := range []string{name + "가", "two\nlines"} {
		if _, e := do(mine, HubRequest{Op: "rename", Name: bad}); e == nil {
			t.Fatal("accepted a name", bad)
		}
	}
	must(mine, HubRequest{Op: "admin", Peer: me, Mode: "off"})
	if _, e := do(mine, HubRequest{Op: "access"}); e != errAccess {
		t.Fatal(e)
	}
	h, e = openHub(root, "Server", hostToken)
	check(t, e)
	if h.db.Host != host || h.db.Name != name {
		t.Fatal("after a restart")
	}
}

func TestAccessCode(t *testing.T) {
	b, e := newHost("100.64.0.9", "Server")
	check(t, e)
	relay, e := b.makeRelay("study.example.org:443")
	check(t, e)
	for _, ep := range []Endpoint{b.Client, relay.endpoint()} {
		code := remembered(ep, "우리 가족").encode("")
		got, e := decodeEndpoint(code)
		check(t, e)
		if got.Token != "" || got.Name != "우리 가족" || strings.Contains(code, b.Client.Token) {
			t.Fatal(code)
		}
		// Invitations stay as older apps read them.
		if invite := ep.encode(id() + id()); strings.HasPrefix(invite, "DF2-") && strings.Count(invite, "~") != 2 {
			t.Fatal(invite)
		}
		// The code is only remembered. Nothing is sent, and no account or token comes of it.
		d := fixture(t)
		call(t, d, Request{Op: "join", Token: code})
		if d.sharing.Client.Token != "" || d.sharing.Known.Name != "우리 가족" {
			t.Fatal(d.sharing)
		}
		shown, e := d.hostConfig(Request{})
		check(t, e)
		if shown["server"] == "" || shown["ip"] != "" {
			t.Fatal(shown)
		}
		denied(t, d, Request{Op: "get"})
	}
}

func TestWhoMayAdminister(t *testing.T) {
	root, hostToken := t.TempDir(), id()+id()
	h, e := openHub(root, "Server", hostToken)
	check(t, e)
	do := func(token string, q HubRequest) (Obj, error) {
		out, _, e := h.apply(q, token, strings.NewReader(""))
		return out, e
	}
	must := func(token string, q HubRequest) Obj {
		t.Helper()
		out, e := do(token, q)
		check(t, e)
		return out
	}
	invited := func(nick string) (string, string) {
		token := id() + id()
		code := must(hostToken, HubRequest{Op: "invite"})["invite"].(string)
		return token, must("", HubRequest{Op: "join", Nick: nick, Secret: token, Invite: code})["me"].(string)
	}
	ask := func(nick string) (string, string) {
		token := id() + id()
		return token, must("", signing("pw", HubRequest{Op: "signup", Nick: nick, Secret: token, Waits: true}))["me"].(string)
	}
	host := must(hostToken, HubRequest{Op: "signups", Mode: "on"})["me"].(string)
	plain, _ := invited("Plain")
	inviter, inviterID := invited("Inviter")
	admin, adminID := invited("Admin")
	must(hostToken, HubRequest{Op: "inviter", Peer: inviterID, Mode: "on"})
	must(hostToken, HubRequest{Op: "admin", Peer: adminID, Mode: "on"})
	waiting, waitingID := ask("Waiting")
	for who, token := range map[string]string{"plain": plain, "inviter": inviter, "waiting": waiting} {
		for _, q := range []HubRequest{{Op: "approve", Peer: waitingID}, {Op: "refuse", Peer: waitingID}, {Op: "admin", Peer: inviterID, Mode: "on"}, {Op: "inviter", Peer: inviterID, Mode: "on"}, {Op: "recover", Peer: adminID}, {Op: "rename", Name: "x"}, {Op: "access"}, {Op: "cancel-invites"}, {Op: "signups", Mode: "off"}, {Op: "revoke", Peer: adminID}} {
			if _, e := do(token, q); e == nil {
				t.Fatal(who, "did", q.Op)
			}
		}
	}
	// Another administrator cannot shut the server computer out, not even by signing in as its account.
	for _, q := range []HubRequest{{Op: "admin", Peer: host, Mode: "off"}, {Op: "revoke", Peer: host}, {Op: "refuse", Peer: host}} {
		if _, e := do(admin, q); e == nil {
			t.Fatal("locked out by", q.Op)
		}
	}
	as := id() + id()
	must("", HubRequest{Op: "join", Secret: as, Invite: must(admin, HubRequest{Op: "recover", Peer: host})["invite"].(string)})
	must(as, HubRequest{Op: "signout"})
	must(admin, HubRequest{Op: "cancel-invites"})
	must(hostToken, HubRequest{Op: "get"})
	// A code dies with the right that made it, also an administrator's.
	code := must(admin, HubRequest{Op: "invite"})["invite"].(string)
	must(hostToken, HubRequest{Op: "admin", Peer: adminID, Mode: "off"})
	if _, e := do("", HubRequest{Op: "join", Nick: "Late", Secret: id() + id(), Invite: code}); e == nil {
		t.Fatal("a demoted administrator's code works")
	}
	// Refusing and revoking stop the token at once, for the journal too.
	must(plain, HubRequest{Op: "journal"})
	plainID := h.db.Tokens[digest(plain)]
	must(hostToken, HubRequest{Op: "revoke", Peer: plainID})
	must(hostToken, HubRequest{Op: "refuse", Peer: waitingID})
	for _, token := range []string{plain, waiting} {
		for _, op := range []string{"get", "journal", "journal-put", "journal-file", "journal-file-put", "journal-drop", "journal-clear"} {
			if _, _, e := h.apply(HubRequest{Op: op}, token, unread{t}); e != errAccess {
				t.Fatal(op, e)
			}
		}
	}
	if _, e := os.Stat(h.vaultDir(plainID)); !os.IsNotExist(e) {
		t.Fatal("the journal stayed")
	}
	// An old request is gone for every purpose before anything is saved.
	old, oldID := ask("Old")
	p := h.db.People[oldID]
	p.Waiting -= requestAge + 1
	h.db.People[oldID] = p
	if requests := must(hostToken, HubRequest{Op: "get"})["requests"].([]Member); len(requests) != 0 {
		t.Fatal(requests)
	}
	if _, e := do(old, HubRequest{Op: "get"}); e != errAccess {
		t.Fatal(e)
	}
	if _, e := do(hostToken, HubRequest{Op: "approve", Peer: oldID}); e == nil {
		t.Fatal("approved an expired request")
	}
	ask("Old")
	// A new device of an administrator sees journal sizes in its first answer.
	must(hostToken, HubRequest{Op: "journal"})
	out := must("", HubRequest{Op: "join", Secret: id() + id(), Invite: must(hostToken, HubRequest{Op: "pair"})["invite"].(string)})
	if out["journals"].(map[string]int64)[host] == 0 {
		t.Fatal(out["journals"])
	}
}

func TestSignInFormKeepsItsServer(t *testing.T) {
	b, e := newHost("100.64.0.9", "Server")
	check(t, e)
	d := fixture(t)
	call(t, d, Request{Op: "join", Token: remembered(b.Client, "B").encode("")})
	for _, op := range []string{"login", "signup"} {
		if _, e := d.roomAPI(context.Background(), Request{Op: op, Host: "100.64.0.8", Nick: "n", Password: "p"}); e == nil || !strings.HasPrefix(e.Error(), "서버가 바뀌었습니다") {
			t.Fatal(op, e)
		}
	}
	d.sharing.Client = Endpoint{IP: "100.64.0.8", Token: id() + id()}
	shown, e := d.hostConfig(Request{})
	check(t, e)
	if shown["serverName"] != "" || shown["server"] != "" {
		t.Fatal("the remembered name stands for the connected server", shown)
	}
}
