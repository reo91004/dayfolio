package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// This is a raw TCP forwarder. It never receives the server's private key.
// The test substitutes a loopback address for DNS only within this process.
func forwardTCP(t *testing.T) (string, func() []byte) {
	t.Helper()
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	check(t, e)
	t.Cleanup(func() { l.Close() })
	var wire bytes.Buffer
	var mu sync.Mutex
	go func() {
		for {
			front, e := l.Accept()
			if e != nil {
				return
			}
			go func() {
				defer front.Close()
				back, e := net.DialTimeout("tcp4", "127.0.0.1:"+relayPort, time.Second)
				if e != nil {
					return
				}
				defer back.Close()
				done := make(chan struct{})
				go func() {
					var captured bytes.Buffer
					io.Copy(back, io.TeeReader(front, &captured))
					mu.Lock()
					wire.Write(captured.Bytes())
					mu.Unlock()
					back.(*net.TCPConn).CloseWrite()
					close(done)
				}()
				io.Copy(front, back)
				front.Close()
				<-done
			}()
		}
	}()
	return l.Addr().String(), func() []byte { mu.Lock(); defer mu.Unlock(); return bytes.Clone(wire.Bytes()) }
}
func TestInviteOnlyRelay(t *testing.T) {
	const name = "study.example.org:443"
	h := fixture(t)
	_, e := h.hostConfig(Request{Op: "start", Host: "127.0.0.1", Nick: "Host"})
	check(t, e)
	defer h.hostConfig(Request{Op: "stop"})
	proxy, wire := forwardTCP(t)
	old := dialRelay
	defer func() { dialRelay = old }()
	dialRelay = func(c context.Context, n, address string) (net.Conn, error) {
		if address != name {
			t.Errorf("unintended network call %q", address)
			return nil, errAccess
		}
		return (&net.Dialer{}).DialContext(c, n, proxy)
	}
	out, e := h.hostConfig(Request{Op: "relay", Host: name})
	check(t, e)
	if out["relayReady"] != true {
		t.Fatal("listener not ready")
	}
	start := call(t, h, Request{Op: "create", Mode: "study", Title: "Lab"})["opened"].(string)
	grant := Request{Op: "invite", Room: start}
	code := call(t, h, grant)["code"].(string)
	if !strings.HasPrefix(code, "DF2-") || strings.Contains(code, "127.0.0.1") {
		t.Fatal("internal route in invite")
	}
	ep, e := decodeEndpoint(code)
	check(t, e)
	fake, e := newHost("127.0.0.1", "Fake")
	check(t, e)
	alternate, e := fake.makeRelay(name)
	check(t, e)
	member := fixture(t)
	denied(t, member, Request{Op: "join", Token: alternate.endpoint().encode(ep.Token)})
	join := Request{Op: "join", Token: code}
	session := call(t, member, join)
	me := session["me"].(string)
	if session["people"].(map[string]any)[me].(map[string]any)["nick"] == "" {
		t.Fatal("no default name")
	}
	if member.sharing.Client.IP != "" || member.sharing.Client.Public != name {
		t.Fatal("unexpected internal address")
	}
	denied(t, fixture(t), join)
	call(t, member, Request{Op: "nickname", Nick: "Guest"})
	check(t, h.entry(sample, Entry{Work: "never-publish-this"}, ""))
	check(t, h.attach(sample, "note", "test.md", strings.NewReader("explicit-shared-content"), 100))
	check(t, h.attach(sample, "paper", "unticked.pdf", strings.NewReader("private-content"), 100))
	shared := h.s.Entries[sample].Files[0]
	call(t, h, Request{Op: "publish", Room: start, Date: sample, Files: []string{shared.ID}, Text: "test"})
	check(t, atom(member.path(".personal-local"), []byte("on")))
	got := call(t, member, Request{Op: "get"})
	raw, _ := json.Marshal(got)
	if bytes.Contains(raw, []byte("never-publish-this")) || bytes.Contains(raw, []byte("unticked.pdf")) {
		t.Fatal("unexpected personal data in room")
	}
	var data struct{ Rooms map[string]Room }
	check(t, json.Unmarshal(raw, &data))
	post := data.Rooms[start].Posts[0]
	f := post.Files[0]
	// The window reads a shared file without adding it to the journal.
	body, e := json.Marshal(Request{Room: start, Post: post.ID, Peer: f.ID, Shared: f})
	check(t, e)
	seen := httptest.NewRecorder()
	(&App{Store: member}).peek(seen, httptest.NewRequest("POST", "/api/peek", bytes.NewReader(body)))
	if seen.Code != 200 || seen.Body.String() != "explicit-shared-content" || len(member.s.Entries[sample].Files) != 0 {
		t.Fatal(seen.Code, seen.Body.String())
	}
	call(t, member, Request{Op: "download", Room: start, Post: post.ID, Peer: f.ID, Shared: f, Date: sample, Rev: member.s.Rev})
	b, e := os.ReadFile(member.file(sample, f))
	check(t, e)
	if string(b) != "explicit-shared-content" {
		t.Fatal("incorrect download")
	}
	// Verify no desktop API or private attachment handler via public port.
	roots := x509.NewCertPool()
	leaf, e := x509.ParseCertificate(ep.Cert)
	check(t, e)
	roots.AddCert(leaf)
	client := http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, ServerName: "study.example.org", MinVersion: tls.VersionTLS13}, DisableKeepAlives: true, DialContext: dialRelay}, Timeout: time.Second * 6}
	for _, p := range []string{"/", "/api/status", "/api/upload", "/api/show", "/file", "/api/host", "/api/space", "/api/prefs"} {
		res, e := client.Post("https://"+name+p, "application/octet-stream", strings.NewReader("{}"))
		check(t, e)
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Fatal("exposed desktop endpoint", p)
		}
	}
	blob := wire()
	if len(blob) == 0 || bytes.Contains(blob, []byte(ep.Token)) || bytes.Contains(blob, []byte(member.sharing.Client.Token)) || bytes.Contains(blob, []byte("explicit-shared-content")) {
		t.Fatal("relay recorded plaintext or no traffic")
	}
	_, e = h.hostConfig(Request{Op: "stop"})
	check(t, e)
	h2, e := openStore(h.root)
	check(t, e)
	_, e = h2.hostConfig(Request{Op: "start"})
	check(t, e)
	defer h2.hostConfig(Request{Op: "stop"})
	call(t, member, Request{Op: "get"})
	_, e = h2.hostConfig(Request{Op: "relay-off"})
	check(t, e)
	denied(t, member, Request{Op: "get"})
	call(t, h2, Request{Op: "get"})
	_, e = h2.hostConfig(Request{Op: "relay", Host: name})
	check(t, e)
	call(t, member, Request{Op: "get"})
	call(t, h2, Request{Op: "revoke", Peer: me})
	denied(t, member, Request{Op: "get"})
}

// tapConn records what an HTTPS proxy reads and writes after ending its own TLS.
type tapConn struct {
	net.Conn
	record func([]byte)
}

func (c tapConn) Read(p []byte) (int, error) {
	n, e := c.Conn.Read(p)
	c.record(p[:n])
	return n, e
}
func (c tapConn) Write(p []byte) (int, error) { c.record(p); return c.Conn.Write(p) }

func TestRelayThroughHTTPSProxy(t *testing.T) {
	// httptest's certificate is valid for this name.
	const name = "example.com:443"
	const public = "https://" + name
	h := fixture(t)
	_, e := h.hostConfig(Request{Op: "start", Host: "127.0.0.1", Nick: "Host"})
	check(t, e)
	defer h.hostConfig(Request{Op: "stop"})
	var seen bytes.Buffer
	var mu sync.Mutex
	record := func(p []byte) { mu.Lock(); defer mu.Unlock(); seen.Write(p) }
	target, e := url.Parse("http://127.0.0.1:" + relayPort)
	check(t, e)
	rp := httputil.NewSingleHostReverseProxy(target)
	rp.Transport = &http.Transport{DialContext: func(c context.Context, n, address string) (net.Conn, error) {
		back, e := (&net.Dialer{}).DialContext(c, n, address)
		if e != nil {
			return nil, e
		}
		return tapConn{back, record}, nil
	}}
	proxy := httptest.NewTLSServer(rp)
	defer proxy.Close()
	oldDial, oldRoots := dialRelay, relayRoots
	defer func() { dialRelay, relayRoots = oldDial, oldRoots }()
	relayRoots = x509.NewCertPool()
	relayRoots.AddCert(proxy.Certificate())
	dialRelay = func(c context.Context, n, address string) (net.Conn, error) {
		if address != name {
			t.Errorf("unintended network call %q", address)
			return nil, errAccess
		}
		return (&net.Dialer{}).DialContext(c, n, proxy.Listener.Addr().String())
	}
	// The second time, the prefix that the app now shows means the same.
	for _, typed := range []string{name, public} {
		out, e := h.hostConfig(Request{Op: "relay", Host: typed})
		check(t, e)
		if out["relayReady"] != true || out["relay"] != public {
			t.Fatal("not set up through HTTPS", out)
		}
	}
	room := call(t, h, Request{Op: "create", Mode: "study", Title: "Lab"})["opened"].(string)
	code := call(t, h, Request{Op: "invite", Room: room})["code"].(string)
	ep, e := decodeEndpoint(code)
	check(t, e)
	if ep.Public != public {
		t.Fatal("invitation lost the kind of proxy", ep.Public)
	}
	member := fixture(t)
	call(t, member, Request{Op: "join", Token: code})
	info, e := member.hostConfig(Request{})
	check(t, e)
	if info["ip"] != "example.com" || info["port"] != "443" || member.sharing.Client.Public != public {
		t.Fatal("unexpected guest address", info)
	}
	check(t, h.attach(sample, "note", "test.md", strings.NewReader("explicit-shared-content"), 100))
	shared := h.s.Entries[sample].Files[0]
	call(t, h, Request{Op: "publish", Room: room, Date: sample, Files: []string{shared.ID}, Text: "explicit-shared-text"})
	raw, _ := json.Marshal(call(t, member, Request{Op: "get"}))
	var data struct{ Rooms map[string]Room }
	check(t, json.Unmarshal(raw, &data))
	post := data.Rooms[room].Posts[0]
	f := post.Files[0]
	call(t, member, Request{Op: "download", Room: room, Post: post.ID, Peer: f.ID, Shared: f, Date: sample, Rev: member.s.Rev})
	b, e := os.ReadFile(member.file(sample, f))
	check(t, e)
	if string(b) != "explicit-shared-content" {
		t.Fatal("incorrect download")
	}
	mu.Lock()
	blob := bytes.Clone(seen.Bytes())
	mu.Unlock()
	if !bytes.Contains(blob, []byte("Upgrade: dayfolio")) {
		t.Fatal("the proxy was not recorded")
	}
	for _, secret := range []string{ep.Token, member.sharing.Client.Token, "explicit-shared-text", "explicit-shared-content"} {
		if bytes.Contains(blob, []byte(secret)) {
			t.Fatal("the proxy saw plaintext")
		}
	}
	res, e := proxy.Client().Get(proxy.URL + "/dayfolio/v1")
	check(t, e)
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatal("plain request accepted", res.Status)
	}
}
func TestRelayAddressForms(t *testing.T) {
	for in, want := range map[string]string{
		"Study.example.org":             "study.example.org:443",
		"study.example.org:5000":        "study.example.org:5000",
		" HTTPS://Study.example.org/ ":  "https://study.example.org:443",
		"https://study.example.org:443": "https://study.example.org:443",
	} {
		if name, addr, e := relayAddress(in); e != nil || name != "study.example.org" || addr != want {
			t.Error(in, name, addr, e)
		}
	}
	b, e := newHost("127.0.0.1", "Host")
	check(t, e)
	b.Relay, e = b.makeRelay("https://study.example.org")
	check(t, e)
	b.Relay.Address = "https://" + b.Relay.Address
	again, e := b.makeRelay("study.example.org:443")
	check(t, e)
	if !bytes.Equal(again.Cert, b.Relay.Cert) {
		t.Fatal("the kind of proxy changed the certificate")
	}
}
func TestRejectInternalTargets(t *testing.T) {
	for _, bad := range []string{"https://local:443", "file:///tmp", "10.0.0.1:443", "localhost:8080", "example.com:8000/abc", "user@study.example.org:90", "a.b.local:12345", "192.168.1.1", "[::1]:443", "my.server:22", "t.example.org:65536", "sample.example.org?key=test", "https://test.org#foo"} {
		if _, _, e := relayAddress(bad); e == nil {
			t.Error("accepted", bad)
		}
	}
	for _, bad := range []string{"127.0.0.1", "100.78.2.1", "::ffff:192.168.1.5", "::1", "169.254.169.254", "172.19.1.9", "192.168.3.4", "fd00::1", "fe80::1", "10.1.1.1"} {
		if publicIP(netip.MustParseAddr(bad)) {
			t.Error("accepted nonpublic address", bad)
		}
	}
	if !publicIP(netip.MustParseAddr("8.8.8.8")) {
		t.Fatal("public range validation failed")
	}
}
func TestPersonalLock(t *testing.T) {
	db := fixture(t)
	a := App{Store: db}
	if !personalLocked(db.root) {
		t.Fatal("new journal should default to local only")
	}
	_, e := db.setPersonalLock(true)
	check(t, e)
	if !personalLocked(db.root) {
		t.Fatal("lock not persisted")
	}
	for _, op := range []string{"notion", "slack-send", "slack-save", "pull", "remote-read", "remote-file", "git", "backup"} {
		req := httptest.NewRequest("POST", "/api/"+op, strings.NewReader(`{"remote":true}`))
		if _, e = a.execute(op, req); e != lockMessage {
			t.Fatal(op, "was not blocked", e)
		}
	}
	check(t, db.entry(sample, Entry{Learn: "local-only"}, ""))
	if _, e = callTool(db.root, true, nil, "read_journal", json.RawMessage(`{"date":"2026-12-29"}`)); e != lockMessage {
		t.Fatal("MCP was not blocked")
	}
	if _, _, e = db.backup(t.TempDir(), "local"); e != nil {
		t.Fatal("local backup blocked")
	}
	_, e = db.setPersonalLock(false)
	check(t, e)
	if personalLocked(db.root) {
		t.Fatal("still locked")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, e = db.sharing.Client.remote(ctx, HubRequest{}, nil, 0); e == nil {
		t.Fatal("missing host accepted")
	}
}

// The page is asked for at the given address, under the public name that the relay routes by.
func TestTouchRelay(t *testing.T) {
	got := make(chan string, 1)
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.Method + " " + r.TLS.ServerName + " " + r.Host
		http.NotFound(w, r)
	}))
	defer s.Close()
	touchRelay("spaces.example.com:443", s.Listener.Addr().String())
	select {
	case v := <-got:
		if v != "GET spaces.example.com spaces.example.com" {
			t.Fatal(v)
		}
	default:
		t.Fatal("nothing arrived")
	}
}
