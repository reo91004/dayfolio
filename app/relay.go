package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Only the collaborative handler can be attached to this listener. Neither the
// desktop handler nor its random loopback prefix are reachable from it.
// An address is "name:port" when the public proxy passes TLS through, and
// "https://name:port" when an HTTPS proxy ends its own TLS and forwards an
// upgraded connection that carries ours.
const relayPort = "47832"

type RelayConfig struct {
	Address  string
	Cert     []byte
	Verified bool
}

var hostLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
var topLabel = regexp.MustCompile(`^[a-z][a-z0-9-]{1,62}$`)
var invalidRelay = errors.New("프록시의 공개 도메인과 수신 포트를 확인하세요. 예시 형식은 domain.example:443입니다")

func relayAddress(input string) (string, string, error) {
	s := strings.ToLower(strings.TrimSpace(input))
	s, https := strings.CutPrefix(s, "https://")
	s = strings.TrimSuffix(s, "/")
	if !strings.Contains(s, ":") {
		s += ":443"
	}
	name, port, e := net.SplitHostPort(s)
	if e != nil || len(name) > 253 || net.ParseIP(name) != nil {
		return "", "", invalidRelay
	}
	labels := strings.Split(name, ".")
	if len(labels) < 2 || !topLabel.MatchString(labels[len(labels)-1]) {
		return "", "", invalidRelay
	}
	for _, l := range labels {
		if !hostLabel.MatchString(l) {
			return "", "", invalidRelay
		}
	}
	switch labels[len(labels)-1] {
	case "local", "lan", "internal", "localhost", "invalid", "onion", "home":
		return "", "", invalidRelay
	}
	n, e := strconv.Atoi(port)
	if e != nil || (n != 443 && n < 1024) || n > 65535 || strconv.Itoa(n) != port {
		return "", "", invalidRelay
	}
	addr := net.JoinHostPort(name, port)
	if https {
		addr = "https://" + addr
	}
	return name, addr, nil
}

var nonPublic = []netip.Prefix{
	nbRange, netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2001::/32"),
}

func publicIP(a netip.Addr) bool {
	a = a.Unmap()
	if !a.IsGlobalUnicast() || a.IsPrivate() || a.IsLoopback() || a.Zone() != "" {
		return false
	}
	if a.Is6() && !netip.MustParsePrefix("2000::/3").Contains(a) {
		return false
	}
	for _, p := range nonPublic {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

// Resolve once and dial the vetted numeric address. A pasted invitation must
// never send an HTTPS request to a local service or a metadata endpoint.
var dialRelay = func(ctx context.Context, network, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	name, port, e := net.SplitHostPort(address)
	if e != nil {
		return nil, invalidRelay
	}
	addrs, e := net.DefaultResolver.LookupNetIP(ctx, "ip", name+".")
	if e != nil {
		return nil, invalidRelay
	}
	for _, ip := range addrs {
		if !publicIP(ip) {
			continue
		}
		c, e := (&net.Dialer{Timeout: 4 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), port))
		if e == nil {
			return c, nil
		}
	}
	return nil, errors.New("공개 중계 주소에 연결할 수 없습니다")
}

// relayRoots verifies an HTTPS proxy's public certificate. Nil means the system's roots.
var relayRoots *x509.CertPool

// bufferedConn first returns what was read ahead of the upgraded stream.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c bufferedConn) Read(p []byte) (int, error) { return c.r.Read(p) }

// dialHTTPS opens a stream through an HTTPS proxy. The caller runs the pinned TLS inside it,
// so the proxy sees only those records.
func dialHTTPS(name string) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		raw, e := dialRelay(ctx, network, address)
		if e != nil {
			return nil, e
		}
		c := tls.Client(raw, &tls.Config{RootCAs: relayRoots, ServerName: name, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}})
		deadline, _ := ctx.Deadline()
		_ = c.SetDeadline(deadline)
		// Proxies route by host name, which browsers send without the default port.
		req, e := http.NewRequest("GET", "https://"+strings.TrimSuffix(address, ":443")+"/dayfolio/v1", nil)
		if e != nil {
			c.Close()
			return nil, e
		}
		req.Header.Set("Connection", "Upgrade")
		req.Header.Set("Upgrade", "dayfolio")
		br := bufio.NewReader(c)
		var res *http.Response
		if e = req.Write(c); e == nil {
			res, e = http.ReadResponse(br, req)
		}
		if e == nil && (res.StatusCode != 101 || !strings.EqualFold(res.Header.Get("Upgrade"), "dayfolio")) {
			e = errors.New("HTTPS 프록시가 연결을 전달하지 않았습니다")
		}
		if e != nil {
			c.Close()
			return nil, e
		}
		_ = c.SetDeadline(time.Time{})
		return bufferedConn{c, br}, nil
	}
}

func (b RoomBook) makeRelay(input string) (RelayConfig, error) {
	name, addr, e := relayAddress(input)
	if e != nil {
		return RelayConfig{}, e
	}
	if len(b.Key) != ed25519.PrivateKeySize {
		return RelayConfig{}, errAccess
	}
	// The certificate names the host only, so it stays when the kind of proxy changes.
	addr = strings.TrimPrefix(addr, "https://")
	if strings.TrimPrefix(b.Relay.Address, "https://") == addr && len(b.Relay.Cert) > 0 {
		return b.Relay, nil
	}
	if strings.TrimPrefix(b.Previous.Address, "https://") == addr && len(b.Previous.Cert) > 0 {
		p := b.Previous
		p.Verified = false
		return p, nil
	}
	key := ed25519.PrivateKey(b.Key)
	num, e := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if e != nil {
		return RelayConfig{}, e
	}
	now := time.Now()
	leaf := x509.Certificate{SerialNumber: num, Subject: pkix.Name{CommonName: "Dayfolio Spaces"}, DNSNames: []string{name}, NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(10, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true}
	cert, e := x509.CreateCertificate(rand.Reader, &leaf, &leaf, key.Public(), key)
	return RelayConfig{Address: addr, Cert: cert}, e
}
func (p RelayConfig) endpoint() Endpoint { return Endpoint{Public: p.Address, Cert: p.Cert} }
func inviteCode(ep Endpoint, out Obj) (string, error) {
	code, _ := out["invite"].(string)
	if !hashRE.MatchString(code) {
		return "", errors.New("초대 발급 실패")
	}
	if a, _ := out["relay"].(string); a != "" {
		cert, _ := out["certificate"].(string)
		b, e := base64.StdEncoding.DecodeString(cert)
		if e != nil {
			return "", invalidRelay
		}
		ep = Endpoint{Public: a, Cert: b}
	}
	return ep.encode(code), nil
}
func decodeGuest(code string) (Endpoint, error) {
	parts := strings.Split(strings.TrimPrefix(code, "DF2-"), "~")
	if len(parts) != 3 || len(code) > 2400 || !hashRE.MatchString(parts[2]) {
		return Endpoint{}, invalidRelay
	}
	b, e := base64.RawURLEncoding.DecodeString(parts[1])
	if e != nil {
		return Endpoint{}, invalidRelay
	}
	ep, e := publicEndpoint(parts[0], b)
	ep.Token = parts[2]
	return ep, e
}
func publicEndpoint(address string, b []byte) (Endpoint, error) {
	name, addr, e := relayAddress(address)
	if e != nil {
		return Endpoint{}, e
	}
	cert, e := x509.ParseCertificate(b)
	if e != nil || cert.IsCA || cert.PublicKeyAlgorithm != x509.Ed25519 || len(cert.DNSNames) != 1 || cert.DNSNames[0] != name {
		return Endpoint{}, errors.New("공동 공간 서버의 인증서가 올바르지 않습니다")
	}
	return Endpoint{Public: addr, Cert: b}, nil
}

// serverURL lists the shared-space server that the app offers for signing in. It holds only the
// public address and certificate, so it can change without a new release of the app. Apps before 1.6
// read server.json and would send the password itself, so this file has another name.
var serverURL = "https://raw.githubusercontent.com/reo91004/dayfolio/main/server-v2.json"

type ServerFile struct {
	Address string `json:"address"`
	Cert    []byte `json:"cert"`
}

// defaultServer returns an empty address when no server is published.
func defaultServer(ctx context.Context) (Endpoint, error) {
	offline := errors.New("공동 공간 서버 정보를 받지 못했습니다. 인터넷 연결을 확인하세요")
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, e := http.NewRequestWithContext(ctx, "GET", serverURL, nil)
	if e != nil {
		return Endpoint{}, e
	}
	req.Header.Set("User-Agent", "Dayfolio")
	res, e := http.DefaultClient.Do(req)
	if e != nil {
		return Endpoint{}, offline
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		return Endpoint{}, nil
	}
	var f ServerFile
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&f) != nil {
		return Endpoint{}, offline
	}
	return publicEndpoint(f.Address, f.Cert)
}

type relayGate struct {
	h     *Hub
	host  string
	slots chan struct{}
	sync.Mutex
	start time.Time
	hits  int
}

// Bound connection load before TLS, and use a fixed handler with no file/web paths.
type relayListener struct {
	net.Listener
	active chan struct{}
}
type relayConn struct {
	net.Conn
	release func()
	once    sync.Once
	r       *bufio.Reader
}

// Read tells the two kinds of proxy apart: TLS starts with a handshake record (0x16), and
// anything else must be the HTTP upgrade that TLS then follows. This happens on the first read,
// under the server's handshake deadline, so a slow client never holds up Accept.
func (c *relayConn) Read(p []byte) (int, error) {
	if c.r == nil {
		head := &io.LimitedReader{R: c.Conn, N: 8 << 10}
		r := bufio.NewReader(head)
		first, e := r.Peek(1)
		if e != nil {
			return 0, e
		}
		if first[0] != 0x16 {
			req, e := http.ReadRequest(r)
			if e != nil || req.Method != "GET" || req.URL.Path != "/dayfolio/v1" || !strings.Contains(strings.ToLower(strings.Join(req.Header.Values("Connection"), ",")), "upgrade") || !strings.EqualFold(req.Header.Get("Upgrade"), "dayfolio") {
				io.WriteString(c.Conn, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
				return 0, io.EOF
			}
			if _, e = io.WriteString(c.Conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dayfolio\r\n\r\n"); e != nil {
				return 0, e
			}
		}
		head.N = math.MaxInt64
		c.r = r
	}
	return c.r.Read(p)
}

func (c *relayConn) Close() error { defer c.once.Do(c.release); return c.Conn.Close() }
func (l *relayListener) Accept() (net.Conn, error) {
	for {
		c, e := l.Listener.Accept()
		if e != nil {
			return nil, e
		}
		host, _, _ := net.SplitHostPort(c.RemoteAddr().String())
		if !hubAddr(host) {
			c.Close()
			continue
		}
		select {
		case l.active <- struct{}{}:
			return &relayConn{Conn: c, release: func() { <-l.active }}, nil
		default:
			c.Close()
		}
	}
}
func (g *relayGate) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || r.TLS.ServerName != g.host || r.URL.Path != "/dayfolio/v1" || r.Method != "POST" || r.Header.Get("Origin") != "" || r.Header.Get("Content-Type") != "application/octet-stream" {
		http.NotFound(w, r)
		return
	}
	g.Lock()
	if time.Since(g.start) >= time.Second {
		g.hits = 0
		g.start = time.Now()
	}
	g.hits++
	busy := g.hits > 40
	g.Unlock()
	if busy {
		http.Error(w, "busy", 429)
		return
	}
	if r.Header.Get("Dayfolio-Check") == "2" && r.ContentLength <= 2048 {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"verified":true}`)
		return
	}
	if r.Header.Get("Authorization") == "" && r.ContentLength > 8192 {
		http.Error(w, "invalid request", 400)
		return
	}
	g.h.serve(w, r, g.slots)
}
func (db *Store) startRelay() error {
	b := db.sharing
	if !b.Enabled || b.Relay.Address == "" || db.relayServer != nil {
		return nil
	}
	name, _, e := relayAddress(b.Relay.Address)
	if e != nil {
		return e
	}
	ln, e := net.Listen("tcp4", net.JoinHostPort(b.Client.IP, relayPort))
	if e != nil {
		return errors.New("외부 초대용 TCP 47832를 열지 못했습니다")
	}
	gate := &relayGate{h: db.hubData, host: name, slots: make(chan struct{}, 16)}
	server := &http.Server{Handler: gate, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 4 * time.Minute, WriteTimeout: 5 * time.Minute, IdleTimeout: hubIdle, MaxHeaderBytes: 16 << 10, ErrorLog: log.New(io.Discard, "", 0)}
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{{Certificate: [][]byte{b.Relay.Cert}, PrivateKey: ed25519.PrivateKey(b.Key)}}}
	db.relayServer = server
	db.publishRoute()
	go func() {
		_ = server.Serve(tls.NewListener(&relayListener{Listener: ln, active: make(chan struct{}, 64)}, cfg))
		db.shareMu.Lock()
		defer db.shareMu.Unlock()
		if db.relayServer == server {
			db.relayServer = nil
			db.publishRoute()
		}
	}()
	return nil
}
func (db *Store) publishRoute() {
	h := db.hubData
	if h == nil {
		return
	}
	h.Lock()
	defer h.Unlock()
	h.relay = RelayConfig{}
	if db.relayServer != nil && db.sharing.Relay.Verified {
		h.relay = db.sharing.Relay
	}
}

// The relay closes its tunnel to this server after about 15 idle minutes. The next visitor would wait
// some 20 seconds for a new one, which is longer than the app waits.
const relayPause = 10 * time.Minute

// keepOpen uses the tunnel of every address of the relay once.
func (p RelayConfig) keepOpen() {
	name, addr, e := relayAddress(p.Address)
	if e != nil {
		return
	}
	addr = strings.TrimPrefix(addr, "https://")
	ips, _ := net.LookupHost(name)
	for _, ip := range ips {
		_, port, _ := net.SplitHostPort(addr)
		touchRelay(addr, net.JoinHostPort(ip, port))
	}
}

// touchRelay asks for a page that the server refuses. It sends nothing private, so the certificate,
// which is the relay's or this server's own, does not matter.
func touchRelay(addr, ip string) {
	t := &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ip)
	}}
	if r, e := (&http.Client{Transport: t, Timeout: time.Minute}).Get("https://" + strings.TrimSuffix(addr, ":443") + "/"); e == nil {
		r.Body.Close()
	}
}
func (db *Store) stopRelay() {
	if db.relayServer != nil {
		_ = db.relayServer.Close()
		db.relayServer = nil
	}
	db.publishRoute()
}

// Called with shareMu held. The probe carries no account or journal data.
func (db *Store) setupRelay(ctx context.Context, addr string) error {
	b := db.sharing
	if len(b.Key) == 0 || db.hubServer == nil {
		return errAccess
	}
	route, e := b.makeRelay(addr)
	if e != nil {
		return e
	}
	direct := strings.TrimPrefix(route.Address, "https://")
	if b.Relay.Address != "" && strings.TrimPrefix(b.Relay.Address, "https://") != direct {
		return errors.New("기존 외부 연결을 끈 후 새 주소를 설정하세요")
	}
	// Commit only after a successful probe. A failed first setup (including
	// a port conflict or interrupted process) must not enable an unverified
	// route on the next maintenance tick or restart.
	before := db.sharing
	b.Relay = route
	db.sharing = b
	if e = db.startRelay(); e != nil {
		db.sharing = before
		return e
	}
	// The user need not know what kind of proxy it is: try HTTPS first, then TLS passthrough.
	verified := false
	for _, address := range []string{"https://" + direct, direct} {
		b.Relay.Address = address
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		v, _, e := b.Relay.endpoint().remote(c, HubRequest{Op: "probe"}, nil, 0)
		cancel()
		if verified = e == nil && v["verified"] == true; verified {
			break
		}
	}
	if !verified {
		db.stopRelay()
		if before.Relay.Verified {
			b.Previous = before.Relay
		}
		b.Relay = RelayConfig{}
		if err := db.configureHub(b); err != nil {
			return err
		}
		return fmt.Errorf("외부 주소 확인 실패로 외부 연결을 껐습니다. 공개 도메인과 대상 포트 %s를 확인하세요. HTTPS 서비스는 대상 프로토콜 HTTP·인증 없음, TLS 통과 서비스는 PROXY Protocol 끄기가 필요합니다", relayPort)
	}
	b.Relay.Verified = true
	if e = db.configureHub(b); e != nil {
		db.stopRelay()
		db.sharing = before
		return e
	}
	db.publishRoute()
	return nil
}
