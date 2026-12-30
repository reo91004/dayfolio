package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const hubPort = "47831"

type Endpoint struct {
	IP     string
	Public string `json:",omitempty"`
	Cert   []byte
	Token  string
	Name   string `json:",omitempty"` // the server's name, in a remembered server and in an access code
}
type RoomBook struct {
	Relay    RelayConfig
	Previous RelayConfig
	Client   Endpoint
	Known    Endpoint // the server signed out of or named by an access code; it never holds a token
	Key      []byte
	Enabled  bool
	Nick     string
}

var nbRange = netip.MustParsePrefix("100.64.0.0/10")

func hubAddr(ip string) bool {
	a, e := netip.ParseAddr(ip)
	return e == nil && (nbRange.Contains(a) || ip == "127.0.0.1")
}
func candidateIPs() []string {
	list := []string{}
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		ip, _, _ := net.ParseCIDR(a.String())
		if ip != nil && !ip.IsLoopback() && hubAddr(ip.String()) {
			list = append(list, ip.String())
		}
	}
	return list
}

// A self-signed, server-only certificate is distributed with the invitation.
// A stable name supports a reassigned NetBird IPv4. Only the pinned certificate
// can authenticate the server. A numeric peer address is dialed directly, except this computer's own.
const hubName = "dayfolio.internal"

func printPair(root string) error {
	var b RoomBook
	if e := readConfig(filepath.Join(root, "rooms.json"), &b); e != nil {
		return e
	}
	if len(b.Key) == 0 || !b.Enabled {
		return errors.New("실행 중인 서버에서만 발급할 수 있습니다")
	}
	v, _, e := b.Client.remote(context.Background(), HubRequest{Op: "pair"}, nil, 0)
	if e != nil {
		return e
	}
	secret, _ := v["invite"].(string)
	if !hashRE.MatchString(secret) {
		return errors.New("발급 실패")
	}
	fmt.Println("관리자 본인 기기용 · 10분 유효 · 타인에게 전달 금지")
	code, e := inviteCode(b.Client, v)
	if e != nil {
		return e
	}
	fmt.Println(code)
	return nil
}
func newHost(ip, nick string) (RoomBook, error) {
	if !hubAddr(ip) || !okWord(nick, 72) {
		return RoomBook{}, errors.New("이 기기의 NetBird IPv4와 관리자 이름을 확인하세요")
	}
	pub, key, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		return RoomBook{}, e
	}
	sn, e := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if e != nil {
		return RoomBook{}, e
	}
	now := time.Now()
	leaf := &x509.Certificate{SerialNumber: sn, Subject: pkix.Name{CommonName: "Dayfolio"}, DNSNames: []string{hubName}, NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(10, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true}
	der, e := x509.CreateCertificate(rand.Reader, leaf, leaf, pub, key)
	return RoomBook{Client: Endpoint{IP: ip, Cert: der, Token: id() + id()}, Key: key, Enabled: true, Nick: nick}, e
}
func (ep Endpoint) encode(secret string) string {
	if ep.Public != "" {
		code := "DF2-" + ep.Public + "~" + base64.RawURLEncoding.EncodeToString(ep.Cert) + "~" + secret
		// Only access codes carry the name: apps up to 1.8.2 read invitations of three parts.
		if secret == "" && ep.Name != "" {
			code += "~" + base64.RawURLEncoding.EncodeToString([]byte(ep.Name))
		}
		return code
	}
	ep.Token = secret
	b, _ := json.Marshal(ep)
	return "DF1-" + base64.RawURLEncoding.EncodeToString(b)
}
func decodeEndpoint(code string) (Endpoint, error) {
	var ep Endpoint
	code = strings.TrimSpace(code)
	if strings.HasPrefix(code, "DF2-") {
		return decodeGuest(code)
	}
	raw, e := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(code, "DF1-"))
	if !strings.HasPrefix(code, "DF1-") || len(code) > 6000 || e != nil || json.Unmarshal(raw, &ep) != nil || ep.Public != "" || ep.Token != "" && !hashRE.MatchString(ep.Token) || !hubAddr(ep.IP) || !validName(ep.Name) {
		return Endpoint{}, errors.New("초대 코드를 다시 확인하세요")
	}
	return ep, nil
}
func (db *Store) configureHub(b RoomBook) error {
	if e := saveConfig(db.path("rooms.json"), b); e != nil {
		return e
	}
	db.sharing = b
	db.member.Store(b.Client.Token)
	return nil
}
func (db *Store) startHub() error {
	b := db.sharing
	if !b.Enabled {
		return nil
	}
	if db.hubServer != nil {
		return db.startRelay()
	}
	if !hubAddr(b.Client.IP) || len(b.Key) != ed25519.PrivateKeySize {
		return errors.New("서버 주소와 키 설정을 확인하세요")
	}
	if db.hubData == nil {
		h, e := openHub(db.path("hub"), b.Nick, b.Client.Token)
		if e != nil {
			return e
		}
		db.hubData = h
	}
	ln, e := net.Listen("tcp4", net.JoinHostPort(b.Client.IP, hubPort))
	if e != nil {
		return errors.New("서버 대기 중입니다. NetBird 주소와 TCP " + hubPort + " 사용 여부를 확인하세요")
	}
	listeners := []net.Listener{ln}
	if b.Client.IP != "127.0.0.1" {
		// macOS sends packets for its own NetBird address into the tunnel, where they are lost.
		// The pair command and the app on this computer connect here instead.
		self, e := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", hubPort))
		if e != nil {
			ln.Close()
			return errors.New("TCP " + hubPort + "를 다른 프로그램이 사용하고 있습니다")
		}
		listeners = append(listeners, self)
	}
	cert := tls.Certificate{Certificate: [][]byte{b.Client.Cert}, PrivateKey: ed25519.PrivateKey(b.Key)}
	srv := &http.Server{Handler: db.hubData, ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 4 * time.Minute, WriteTimeout: 5 * time.Minute, IdleTimeout: hubIdle, MaxHeaderBytes: 16 << 10}
	db.hubServer = srv
	for _, l := range listeners {
		go func() {
			e := srv.Serve(tls.NewListener(l, &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}}))
			if e != http.ErrServerClosed {
				srv.Close() // Free both addresses so that maintain can open them again.
			}
			db.shareMu.Lock()
			if db.hubServer == srv {
				db.hubServer = nil
			}
			db.shareMu.Unlock()
		}()
	}
	return db.startRelay()
}

// shown is the address as the window shows it.
func (ep Endpoint) shown() string {
	if ep.Public != "" {
		return strings.TrimPrefix(ep.Public, "https://")
	}
	return ep.IP
}

// remembered is what stays of a connection after signing out: the way back, without the token.
func remembered(ep Endpoint, name string) Endpoint {
	ep.Token, ep.Name = "", name
	return ep
}

// closeHub lets transfers in progress finish for a short time before the program exits.
func (db *Store) closeHub() {
	db.shareMu.Lock()
	servers := []*http.Server{db.hubServer, db.relayServer}
	db.shareMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for _, s := range servers {
		if s != nil {
			_ = s.Shutdown(ctx)
		}
	}
}
func (db *Store) maintain() bool {
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	if db.sharing.Enabled {
		_ = db.startHub()
		if db.relayServer != nil && db.sharing.Relay.Verified && time.Since(db.relayTouched) > relayPause {
			db.relayTouched = time.Now()
			go db.sharing.Relay.keepOpen()
		}
		return true
	}
	return false
}
func (db *Store) hostConfig(v Request) (Obj, error) {
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	b := db.sharing
	switch v.Op {
	case "start":
		if len(b.Key) == 0 {
			if b.Client.Token != "" {
				return nil, errors.New("다른 서버에 연결되어 있습니다")
			}
			ip := strings.TrimSpace(v.Host)
			if ip != "127.0.0.1" && !slices.Contains(candidateIPs(), ip) {
				return nil, errors.New("이 기기의 NetBird IPv4 주소를 선택하세요")
			}
			var e error
			b, e = newHost(ip, strings.TrimSpace(v.Nick))
			if e != nil {
				return nil, e
			}
		}
		b.Enabled = true
		if e := db.configureHub(b); e != nil {
			return nil, e
		}
		if e := db.startHub(); e != nil {
			return nil, e
		}
	case "relay":
		if e := db.setupRelay(context.Background(), v.Host); e != nil {
			return nil, e
		}
		b = db.sharing
	case "relay-off":
		if len(b.Key) == 0 {
			return nil, errAccess
		}
		if b.Relay.Verified {
			b.Previous = b.Relay
		}
		b.Relay = RelayConfig{}
		if e := db.configureHub(b); e != nil {
			return nil, e
		}
		db.stopRelay()
	case "stop":
		b.Enabled = false
		if e := db.configureHub(b); e != nil {
			return nil, e
		}
		db.stopRelay()
		if db.hubServer != nil {
			srv := db.hubServer
			db.hubServer = nil
			_ = srv.Close()
		}
	case "address":
		addr := strings.TrimSpace(v.Host)
		if b.Client.Public != "" || b.Enabled || b.Client.Token == "" || !hubAddr(addr) || (len(b.Key) > 0 && !slices.Contains(candidateIPs(), addr)) {
			return nil, errors.New("서버를 중지하고 NetBird 주소를 확인하세요")
		}
		b.Client.IP = addr
		if e := db.configureHub(b); e != nil {
			return nil, e
		}
	case "forget":
		if len(b.Key) != 0 {
			return nil, errors.New("서버 컴퓨터에서는 연결을 삭제할 수 없습니다")
		}
		if e := db.configureHub(RoomBook{Known: remembered(b.Client, "")}); e != nil {
			return nil, e
		}
		if e := db.hubAccount(nil); e != nil {
			return nil, e
		}
		b = db.sharing
	}
	shown, port := b.Client.IP, hubPort
	if b.Client.Public != "" {
		shown, port, _ = net.SplitHostPort(strings.TrimPrefix(b.Client.Public, "https://"))
	}
	known := b.Known
	if b.Client.Token != "" {
		known = Endpoint{} // the connected server may be another one
	}
	return Obj{"server": known.shown(), "serverName": known.Name, "ip": shown, "port": port, "guest": b.Client.Public != "", "relay": b.Relay.Address, "relayReady": db.relayServer != nil && b.Relay.Verified, "host": len(b.Key) > 0, "running": db.hubServer != nil, "enabled": b.Enabled, "ips": candidateIPs()}, nil
}

// patientConn gives up when nothing moves for a while, however long the whole transfer takes.
type patientConn struct{ net.Conn }

func (c patientConn) extend() { _ = c.SetDeadline(time.Now().Add(hubIdle)) }
func (c patientConn) Read(p []byte) (int, error) {
	n, e := c.Conn.Read(p)
	if n > 0 {
		c.extend()
	}
	return n, e
}
func (c patientConn) Write(p []byte) (int, error) {
	n, e := c.Conn.Write(p)
	if n > 0 {
		c.extend()
	}
	return n, e
}

// hubClients keeps one client per server, because a new connection through a far proxy takes seconds.
var hubClients sync.Map

func hubClient(name, addr string, cert []byte, dial func(context.Context, string, string) (net.Conn, error)) (*http.Client, error) {
	leaf, e := x509.ParseCertificate(cert)
	if e != nil || leaf.IsCA || leaf.VerifyHostname(name) != nil {
		return nil, errors.New("초대에 포함된 서버 인증서가 올바르지 않습니다")
	}
	roots := x509.NewCertPool()
	roots.AddCert(leaf)
	patient := func(ctx context.Context, network, address string) (net.Conn, error) {
		c, e := dial(ctx, network, address)
		if e != nil {
			return nil, e
		}
		p := patientConn{c}
		p.extend()
		return p, nil
	}
	// The connection is dropped before the server does it, so no request meets a closed one.
	t := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, ServerName: name, MinVersion: tls.VersionTLS13}, IdleConnTimeout: hubIdle - 10*time.Second, MaxIdleConnsPerHost: 1, DialContext: patient, TLSHandshakeTimeout: 10 * time.Second}
	c, _ := hubClients.LoadOrStore(addr+string(cert), &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }})
	return c.(*http.Client), nil
}

// remote sends one request, followed by size bytes from body.
func (ep Endpoint) remote(ctx context.Context, q HubRequest, body io.Reader, size int64) (Obj, io.ReadCloser, error) {
	var out Obj
	r, e := ep.ask(ctx, q, body, size, &out)
	if e == nil && r == nil && out == nil {
		e = errors.New("공동 공간의 응답을 읽지 못했습니다")
	}
	return out, r, e
}

// refusal is the server's own answer that it did not do what was asked.
type refusal string

func (r refusal) Error() string { return string(r) }

// ask reads the answer into out, except for a file, which it returns.
func (ep Endpoint) ask(ctx context.Context, q HubRequest, body io.Reader, bodySize int64, out any) (io.ReadCloser, error) {
	file := q.Op == "download" || q.Op == "journal-file"
	name, addr := hubName, net.JoinHostPort(ep.IP, hubPort)
	dial := (&net.Dialer{Timeout: 6 * time.Second}).DialContext
	if ep.Public != "" {
		var e error
		name, addr, e = relayAddress(ep.Public)
		if e != nil {
			return nil, e
		}
		dial = func(ctx context.Context, network, address string) (net.Conn, error) {
			return dialRelay(ctx, network, address)
		}
		if strings.HasPrefix(addr, "https://") {
			dial = dialHTTPS(name)
		}
	} else if !hubAddr(ep.IP) {
		return nil, errors.New("서버를 시작하거나 초대 코드를 입력하세요")
	} else if slices.Contains(candidateIPs(), ep.IP) {
		addr = net.JoinHostPort("127.0.0.1", hubPort)
	}
	c, e := hubClient(name, addr, ep.Cert, dial)
	if e != nil {
		return nil, e
	}
	meta, e := json.Marshal(q)
	if e != nil {
		return nil, e
	}
	size := int64(len(meta))
	if size > 1<<20 {
		return nil, errors.New("보낼 내용을 줄여 주세요")
	}
	var send io.Reader = bytes.NewReader(meta)
	if bodySize > 0 {
		send = io.MultiReader(send, io.LimitReader(body, bodySize))
		size += bodySize
	}
	if !file {
		// A server that answers in drips must not hold the app for good. A download has its own limit.
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, transferTime(size))
		defer cancel()
	}
	req, e := http.NewRequestWithContext(ctx, "POST", "https://"+strings.TrimPrefix(addr, "https://")+"/dayfolio/v1", send)
	if e != nil {
		return nil, e
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Dayfolio-Meta", strconv.Itoa(len(meta)))
	req.ContentLength = size
	if q.Op == "probe" {
		c.CloseIdleConnections() // the check is about reaching the server anew
		req.Header.Set("Dayfolio-Check", "2")
	} else if ep.Token != "" {
		req.Header.Set("Authorization", "Bearer "+ep.Token)
	}
	res, e := c.Do(req)
	if e != nil {
		if ep.Public != "" {
			return nil, errors.New("공동 공간에 연결하지 못했습니다. 서버 운영자에게 외부 주소와 초대 코드 상태를 확인해 주세요")
		}
		return nil, errors.New("서버에 연결하지 못했습니다. NetBird 연결, 접근 정책, 서버 실행 상태와 인증서를 확인하세요")
	}
	if file && res.StatusCode == 200 && res.Header.Get("Content-Type") == "application/octet-stream" {
		return res.Body, nil
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		return nil, refusal("서버가 바쁩니다. 잠시 뒤에 다시 시도하세요")
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, 2*maxHubJSON))
	var failed struct{ Error string }
	if e != nil || json.Unmarshal(b, &failed) != nil {
		return nil, errors.New("공동 공간의 응답을 읽지 못했습니다")
	}
	// A server from 1.5 wants the password itself and knows nothing of journals.
	if strings.HasPrefix(failed.Error, "비밀번호는 8자 이상") || failed.Error == "지원하지 않는 서버 작업입니다" {
		return nil, refusal("서버 프로그램이 오래되었습니다. 서버 관리자에게 업데이트를 요청하세요")
	}
	if failed.Error != "" {
		return nil, refusal(failed.Error)
	}
	if res.StatusCode != 200 || file || json.Unmarshal(b, out) != nil {
		return nil, errors.New("서버에서 요청을 처리하지 못했습니다")
	}
	return nil, nil
}
func (db *Store) joinHub(ctx context.Context, v Request) (Obj, error) {
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	if db.sharing.Client.Token != "" {
		return nil, errors.New("현재 서버 연결을 먼저 해제하세요")
	}
	q := HubRequest{Op: v.Op, Secret: id() + id(), Nick: v.Nick, Waits: true}
	var ep Endpoint
	var key journalKey
	var e error
	if v.Op == "join" {
		ep, e = decodeEndpoint(v.Token)
		if e == nil && ep.Token == "" {
			// An access code only says where to sign in. Nothing is sent to the server yet.
			b := db.sharing
			b.Known = ep
			return Obj{}, db.configureHub(b)
		}
		q.Invite = ep.Token
	} else {
		ep = db.sharing.Known
		if len(ep.Cert) == 0 {
			e = errors.New("접속 코드나 초대 코드를 먼저 입력하세요")
		} else if v.Host != ep.shown() {
			// Another window may have chosen a different server since the form was opened.
			e = errors.New("서버가 바뀌었습니다. 새로고침한 뒤 다시 시도하세요")
		}
		if e == nil && v.Op == "signup" {
			key = newJournalKey()
			e = q.lock(key, v.Password)
		} else if e == nil {
			q.Proof, e = loginProof(v.Password)
		}
	}
	if e != nil {
		return nil, e
	}
	known := db.sharing.Known
	ep.Token, ep.Name = "", ""
	out, _, e := ep.remote(ctx, q, nil, 0)
	if e != nil {
		return nil, e
	}
	if v.Op == "login" {
		var w WrappedKey
		b, _ := json.Marshal(out["key"])
		_ = json.Unmarshal(b, &w)
		if key, e = w.unwrap(v.Password); e != nil {
			return nil, e
		}
		delete(out, "key")
	}
	ep.Token = q.Secret
	if e = db.configureHub(RoomBook{Client: ep, Known: known}); e != nil {
		return nil, e
	}
	return out, db.hubAccount(key)
}

// lock prepares a new password: the value to sign in with, and the journal's key locked with it.
func (q *HubRequest) lock(key journalKey, password string) (e error) {
	if password == "" {
		return errors.New("비밀번호를 입력하세요")
	}
	if q.Proof, e = loginProof(password); e == nil {
		q.Key, e = key.wrap(password)
	}
	return e
}
func (db *Store) roomAPI(ctx context.Context, v Request) (Obj, error) {
	switch v.Op {
	case "join", "signup", "login":
		return db.joinHub(ctx, v)
	}
	db.shareMu.Lock()
	cfg := db.sharing
	db.shareMu.Unlock()
	ep := cfg.Client
	if v.Op == "signout" && len(cfg.Key) > 0 {
		return nil, errAccess
	}
	q := HubRequest{Op: v.Op, Nick: v.Nick, Room: v.Room, Peer: v.Peer, Post: v.Post, Mode: v.Mode, Name: v.Title, Goal: v.Goal, Date: v.Date, Parent: v.Parent, Text: v.Text, Ask: v.Ask, Next: v.Next, Days: v.Days, Lectures: v.Lectures, Secret: v.Revision, Replies: v.Replies}
	var key journalKey
	if v.Op == "password" {
		db.Lock()
		key = db.journal.at("").Key // the key of a Google Drive journal is never locked with this password
		db.Unlock()
		if key == nil {
			key = newJournalKey()
		}
		if e := q.lock(key, v.Password); e != nil {
			return nil, e
		}
	}
	var files []io.Closer
	var parts []io.Reader
	var total int64
	defer func() {
		for _, f := range files {
			f.Close()
		}
	}()
	if v.Op == "publish" {
		if len(v.Files)+len(v.uploads) > 20 {
			return nil, errors.New("게시물에 파일을 최대 20개까지 선택하세요")
		}
		for _, key := range v.Files {
			db.Lock()
			f, ok := db.find(v.Date, key)
			db.Unlock()
			if !ok || f.Size > shareFileLimit || total+f.Size > postLimit {
				return nil, errors.New("자료를 확인하세요. 하나당 128 MiB, 합계 256 MiB까지 공유합니다")
			}
			total += f.Size
			src, e := os.Open(db.file(v.Date, f))
			if e != nil {
				return nil, e
			}
			files = append(files, src)
			parts = append(parts, io.LimitReader(src, f.Size))
			f.ID = ""
			q.Files = append(q.Files, f)
		}
		for _, u := range v.uploads {
			src, e := u.Open()
			if e != nil {
				return nil, e
			}
			files = append(files, src)
			sum := sha256.New()
			n, e := io.Copy(sum, src)
			if e == nil {
				_, e = src.Seek(0, io.SeekStart)
			}
			if e != nil {
				return nil, e
			}
			if n > shareFileLimit || total+n > postLimit {
				return nil, errors.New("자료를 확인하세요. 하나당 128 MiB, 합계 256 MiB까지 공유합니다")
			}
			f := File{Name: safeName(u.Filename), Kind: "other", Size: n, SHA: hex.EncodeToString(sum.Sum(nil))}
			// The server refuses the same content twice.
			if !slices.ContainsFunc(q.Files, func(x File) bool { return x.SHA == f.SHA }) {
				total += n
				q.Files = append(q.Files, f)
				parts = append(parts, src)
			}
		}
	}
	if v.Op == "download" {
		return db.retrieveShared(ctx, ep, q, v)
	}
	out, _, e := ep.remote(ctx, q, io.MultiReader(parts...), total)
	if e != nil {
		return nil, e
	}
	if v.Op == "invite" || v.Op == "pair" || v.Op == "recover" {
		secret, _ := out["invite"].(string)
		if !hashRE.MatchString(secret) {
			return nil, errors.New("초대를 발급할 수 없습니다")
		}
		code, e := inviteCode(ep, out)
		if e != nil {
			return nil, e
		}
		return Obj{"code": code, "external": strings.HasPrefix(code, "DF2-")}, nil
	}
	if v.Op == "access" {
		name, _ := out["name"].(string)
		at := ep
		if a, _ := out["relay"].(string); a != "" {
			cert, _ := out["certificate"].(string)
			b, e := base64.StdEncoding.DecodeString(cert)
			if e != nil {
				return nil, invalidRelay
			}
			at = Endpoint{Public: a, Cert: b}
		}
		code := remembered(at, name).encode("")
		return Obj{"code": code, "external": strings.HasPrefix(code, "DF2-")}, nil
	}
	if v.Op == "signout" {
		name, _ := out["name"].(string)
		db.shareMu.Lock()
		defer db.shareMu.Unlock()
		if db.sharing.Client.Token == ep.Token {
			e = errors.Join(db.configureHub(RoomBook{Known: remembered(ep, name)}), db.hubAccount(nil))
		}
	}
	if v.Op == "password" {
		db.Lock()
		defer db.Unlock()
		if db.journal.at("").Key == nil {
			e = db.setHubKey(key)
		}
	}
	return out, e
}

// peek passes a file of a shared post on to the window, which shows it without adding it to the journal
// and checks it against its sha256 there.
func (a *App) peek(w http.ResponseWriter, r *http.Request) {
	v := Request{}
	e := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&v)
	f := v.Shared
	if e != nil || !hashRE.MatchString(f.SHA) || f.Size < 0 || f.Size > shareFileLimit {
		e = errors.New("공유 자료 정보를 확인하세요")
	}
	var src io.ReadCloser
	if e == nil {
		a.shareMu.Lock()
		ep := a.sharing.Client
		a.shareMu.Unlock()
		ctx, cancel := context.WithTimeout(r.Context(), transferTime(f.Size))
		defer cancel()
		_, src, e = ep.remote(ctx, HubRequest{Op: "download", Room: v.Room, Post: v.Post, Peer: v.Peer}, nil, 0)
	}
	if e != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(Obj{"error": e.Error()})
		return
	}
	defer src.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(f.Size, 10))
	io.Copy(w, io.LimitReader(src, f.Size))
}

func (db *Store) retrieveShared(ctx context.Context, ep Endpoint, q HubRequest, v Request) (Obj, error) {
	f := v.Shared
	if !validDate(v.Date) || f.Name != safeName(f.Name) || !hashRE.MatchString(f.SHA) || f.Size < 0 || f.Size > shareFileLimit || !validKind(f.Kind) {
		return nil, errors.New("공유 자료 정보를 확인하세요")
	}
	ctx, cancel := context.WithTimeout(ctx, transferTime(f.Size))
	defer cancel()
	_, r, e := ep.remote(ctx, q, nil, 0)
	if e != nil {
		return nil, e
	}
	defer r.Close()
	temp := filepath.Join(db.root, ".shared-"+id())
	defer os.Remove(temp)
	n, h, e := writeBlob(temp, r, f.Size)
	if e != nil || f.Size != n || f.SHA != h {
		return nil, errors.New("공유 자료가 변경되었거나 누락되었습니다")
	}
	db.Lock()
	defer db.Unlock()
	fresh, e := db.place(temp, f)
	if e != nil {
		return nil, e
	}
	if e = db.link(v.Date, f, ""); e != nil {
		if fresh {
			_ = os.Remove(db.file(v.Date, f))
		}
		return nil, e
	}
	return Obj{"state": db.s}, nil
}
