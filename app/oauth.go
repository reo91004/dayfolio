package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// slackClientID names the Slack app the lab registers once with slack-app.json. While it is empty,
// Slack is connected with a pasted token.
var slackClientID = ""

// The lab's Google "Desktop app" client, set when a release is built. Google does not treat the
// secret of an installed app as one. While they are empty, Google Drive cannot be connected.
var googleClientID, googleClientSecret = "", ""

const driveScope = "https://www.googleapis.com/auth/drive.appdata"

var (
	notionAuth = "https://mcp.notion.com"
	// Slack compares the redirect address exactly, so its port is fixed and listed in slack-app.json.
	slackPort   = "47833"
	googleAuth  = "https://accounts.google.com/o/oauth2/v2/auth"
	googleOAuth = "https://oauth2.googleapis.com"
	signInLimit = 5 * time.Minute
	openURL     = opener
	authClient  = &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

var serviceName = map[string]string{"notion": "Notion", "slack": "Slack", "google": "Google Drive"}

// link is what may be read about a connection. The tokens are only in the secret store.
type link struct {
	Method    string `json:"method"` // "oauth" or "token"
	Name      string `json:"name"`
	Client    string `json:"client"`
	Expired   bool   `json:"expired"`
	Plain     bool   `json:"plain"` // the secret store is a plain file
	Page      string `json:"page"`
	PageTitle string `json:"pageTitle"`
}

type grant struct {
	Access  string `json:"access"`
	Refresh string `json:"refresh,omitempty"`
	Expires int64  `json:"expires,omitempty"`
}

// visit is a permission page that was opened in the browser and has not led to an answer yet.
type visit struct {
	srv  *http.Server
	url  string
	used bool // the answer came and is being dealt with
}

type accounts struct {
	// refreshMu serialises everything that reads or replaces a token: a refresh token works once.
	// Its holder never takes the Store lock.
	refreshMu sync.Mutex
	linkMu    sync.Mutex
	links     map[string]link
	grants    map[string]grant
	pending   map[string]*visit
	failed    map[string]string
}

func (db *Store) loadLinks() error {
	db.links, db.grants, db.pending, db.failed = map[string]link{}, map[string]grant{}, map[string]*visit{}, map[string]string{}
	return readConfig(db.path("links.json"), &db.links)
}

func (db *Store) linked(service string) (link, bool) {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	l, ok := db.links[service]
	return l, ok
}

func (db *Store) setLink(service string, l *link) error {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	if l == nil {
		delete(db.links, service)
		delete(db.grants, service)
		delete(db.failed, service)
	} else {
		db.links[service] = *l
	}
	return saveConfig(db.path("links.json"), db.links)
}

// linkInfo is what the page may know. It never holds a token.
func (db *Store) linkInfo() Obj {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	out := Obj{"slackSignIn": slackClientID != "", "slackApp": slackAppURL(), "googleSignIn": googleClientID != ""}
	for service := range serviceName {
		l, address := db.links[service], ""
		if p := db.pending[service]; p != nil && !p.used {
			address = p.url
		}
		out[service] = Obj{"url": address, "method": l.Method, "name": l.Name, "expired": l.Expired, "plain": l.Plain, "page": l.Page, "pageTitle": l.PageTitle, "pending": db.pending[service] != nil, "error": db.failed[service]}
	}
	return out
}

// keep stores the tokens before anything uses them. refreshMu is held.
func (db *Store) keep(service string, l link, g grant) error {
	b, _ := json.Marshal(g)
	plain, e := secretSave(db.root, service, string(b))
	if e != nil {
		return fmt.Errorf("로그인 정보를 저장하지 못했습니다. %w", e)
	}
	db.use(service, g)
	l.Plain = plain
	return db.setLink(service, &l)
}

func (db *Store) use(service string, g grant) {
	db.linkMu.Lock()
	db.grants[service] = g
	db.linkMu.Unlock()
}

func (db *Store) stored(service string) (grant, error) {
	db.linkMu.Lock()
	g, ok := db.grants[service]
	db.linkMu.Unlock()
	if ok {
		return g, nil
	}
	s, e := secretLoad(db.root, service)
	if e == nil {
		e = json.Unmarshal([]byte(s), &g)
	}
	if e != nil {
		return g, fmt.Errorf("저장된 로그인 정보를 읽지 못했습니다. 컴퓨터 암호를 묻는 창이 뜨면 입력하고, 그래도 안 되면 다시 로그인하세요. %w", e)
	}
	db.use(service, g)
	return g, nil
}

func signInAgain(service string) error {
	if service == "google" {
		return errors.New("Google Drive 로그인이 만료되었습니다. Google Drive에 다시 연결해 주세요")
	}
	return fmt.Errorf("%s 로그인이 만료되었습니다. 외부 연동에서 다시 연결해 주세요", serviceName[service])
}

// access returns a usable token, or "" when the service is not connected. stale is a token the
// service has just refused.
func (db *Store) access(ctx context.Context, service, stale string) (string, error) {
	db.refreshMu.Lock()
	defer db.refreshMu.Unlock()
	l, ok := db.linked(service)
	if !ok {
		return "", nil
	}
	if l.Expired {
		return "", signInAgain(service)
	}
	g, e := db.stored(service)
	if e != nil {
		return "", e
	}
	if g.Refresh == "" || g.Access != stale && (g.Expires == 0 || time.Now().Unix() < g.Expires-300) {
		return g.Access, nil
	}
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {g.Refresh}, "client_id": {l.Client}}
	// A window that closes now must not lose the rotated token on its way back.
	next, _, e := tokenRequest(context.WithoutCancel(ctx), service, form)
	if errors.Is(e, errGrantDead) {
		l.Expired = true
		e = errors.Join(secretDelete(db.root, service), db.setLink(service, &l))
		db.changed()
		return "", errors.Join(signInAgain(service), e)
	}
	if e != nil {
		return "", e
	}
	if next.Refresh == "" {
		next.Refresh = g.Refresh
	}
	// The old token is used up, so the new one counts even if it cannot be saved.
	db.use(service, next)
	if e = db.keep(service, l, next); e != nil {
		return "", e
	}
	return next.Access, nil
}

var errGrantDead = errors.New("grant is no longer valid")

func tokenRequest(ctx context.Context, service string, form url.Values) (grant, string, error) {
	endpoint, client := notionAuth+"/token", authClient
	switch service {
	case "slack":
		endpoint, client = slackRoot+"oauth.v2.access", slackClient
	case "google":
		endpoint = googleOAuth + "/token"
		form.Set("client_secret", googleClientSecret)
	default:
		form.Set("resource", notionAuth+"/mcp")
	}
	req, e := http.NewRequestWithContext(ctx, "POST", endpoint, strings.NewReader(form.Encode()))
	if e != nil {
		return grant{}, "", e
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, e := client.Do(req)
	if e != nil {
		return grant{}, "", fmt.Errorf("%s에 연결할 수 없습니다", serviceName[service])
	}
	defer res.Body.Close()
	type tokens struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Seconds int64  `json:"expires_in"`
	}
	var r struct {
		tokens
		User      tokens `json:"authed_user"` // Slack puts a user's tokens here
		Error     string `json:"error"`
		Scope     string `json:"scope"`
		IDToken   string `json:"id_token"`
		Workspace string `json:"workspace_name"`
		Team      struct{ Name string }
	}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&r) != nil {
		return grant{}, "", fmt.Errorf("%s 응답을 확인할 수 없습니다 (%d)", serviceName[service], res.StatusCode)
	}
	if slices.Contains([]string{"invalid_grant", "invalid_refresh_token", "token_expired", "token_revoked"}, r.Error) {
		return grant{}, "", errGrantDead
	}
	t := r.tokens
	if r.User.Access != "" {
		t = r.User
	}
	if res.StatusCode != 200 || r.Error != "" || t.Access == "" {
		return grant{}, "", fmt.Errorf("%s에서 로그인을 거절했습니다 (%d %s)", serviceName[service], res.StatusCode, r.Error)
	}
	g := grant{Access: t.Access, Refresh: t.Refresh}
	if t.Seconds > 0 {
		g.Expires = time.Now().Unix() + t.Seconds
	}
	name := r.Workspace + r.Team.Name
	if service == "google" && form.Get("grant_type") == "authorization_code" {
		// The permission page lets the user untick each item.
		if !slices.Contains(strings.Fields(r.Scope), driveScope) {
			return grant{}, "", errors.New("Google Drive 권한이 필요합니다. 다시 연결하면서 Drive 항목에 체크해 주세요")
		}
		name = email(r.IDToken)
	}
	return g, name, nil
}

// email reads the address out of an ID token. It came straight from Google over TLS, so its
// signature does not need checking.
func email(idToken string) string {
	var claims struct{ Email string }
	if parts := strings.Split(idToken, "."); len(parts) == 3 {
		b, _ := base64.RawURLEncoding.DecodeString(parts[1])
		_ = json.Unmarshal(b, &claims)
	}
	return claims.Email
}

func randomURLSafe() string {
	b := make([]byte, 32)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func registerNotion(ctx context.Context, redirect string) (string, error) {
	body, _ := json.Marshal(Obj{"client_name": "Dayfolio", "redirect_uris": []string{redirect}, "grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"}, "token_endpoint_auth_method": "none"})
	req, e := http.NewRequestWithContext(ctx, "POST", notionAuth+"/register", strings.NewReader(string(body)))
	if e != nil {
		return "", e
	}
	req.Header.Set("Content-Type", "application/json")
	res, e := authClient.Do(req)
	if e != nil {
		return "", errors.New("Notion에 연결할 수 없습니다")
	}
	defer res.Body.Close()
	var r struct {
		ID string `json:"client_id"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&r) != nil || r.ID == "" {
		return "", fmt.Errorf("Notion에 앱을 등록하지 못했습니다 (%d)", res.StatusCode)
	}
	return r.ID, nil
}

// claim reports whether v is still the waiting sign-in, so its answer counts only once.
func (db *Store) claim(service string, v *visit) bool {
	db.linkMu.Lock()
	mine := db.pending[service] == v && !v.used
	v.used = v.used || mine
	db.linkMu.Unlock()
	if mine {
		db.changed()
	}
	return mine
}

// awaited reports whether nobody stopped the claimed sign-in meanwhile.
func (db *Store) awaited(service string, v *visit) bool {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	return db.pending[service] == v
}

// endSignIn closes a claimed sign-in. The message is empty when it worked.
func (db *Store) endSignIn(service string, v *visit, message string) {
	db.linkMu.Lock()
	if db.pending[service] == v {
		delete(db.pending, service)
		db.failed[service] = message
	}
	db.linkMu.Unlock()
	db.changed()
}

func (db *Store) stopSignIn(service string) {
	db.linkMu.Lock()
	defer db.linkMu.Unlock()
	if v := db.pending[service]; v != nil {
		v.srv.Close()
		delete(db.pending, service)
	}
	delete(db.failed, service)
}

// connect opens the service's permission page and waits for the browser to come back.
func (db *Store) connect(ctx context.Context, service string) error {
	if serviceName[service] == "" || service == "slack" && slackClientID == "" || service == "google" && googleClientID == "" {
		return errors.New("이 연결은 아직 쓸 수 없습니다")
	}
	db.linkMu.Lock()
	open := db.pending[service]
	busy := open != nil && open.used
	db.linkMu.Unlock()
	if busy {
		return errors.New("연결하는 중입니다. 잠시 기다려 주세요.")
	}
	if open != nil {
		// The page that is open already stays valid as well.
		return browse(open.url)
	}
	db.stopSignIn(service)
	address := "127.0.0.1:0"
	if service == "slack" {
		address = "127.0.0.1:" + slackPort
	}
	listeners := []net.Listener{}
	l, e := net.Listen("tcp4", address)
	if e != nil {
		return fmt.Errorf("로그인 결과를 받을 포트를 열지 못했습니다. %w", e)
	}
	listeners = append(listeners, l)
	_, port, _ := net.SplitHostPort(l.Addr().String())
	redirect, client, authorize := "http://127.0.0.1:"+port+"/callback", "", notionAuth+"/authorize"
	q := url.Values{"response_type": {"code"}}
	if service == "slack" {
		// A browser may resolve localhost to the IPv6 loopback first.
		if l6, e := net.Listen("tcp6", "[::1]:"+port); e == nil {
			listeners = append(listeners, l6)
		}
		redirect, client, authorize = "http://localhost:"+port+"/callback", slackClientID, "https://slack.com/oauth/v2/authorize"
		q = url.Values{"user_scope": {"files:write,channels:read,groups:read"}}
	} else if service == "google" {
		client, authorize = googleClientID, googleAuth
		// Without consent asked again, Google leaves out the token that keeps the connection.
		q.Set("scope", "openid email "+driveScope)
		q.Set("access_type", "offline")
		q.Set("prompt", "consent")
	} else {
		if client, e = registerNotion(ctx, redirect); e != nil {
			l.Close()
			return e
		}
		q.Set("resource", notionAuth+"/mcp")
	}
	state, verifier := randomURLSafe(), randomURLSafe()
	sum := sha256.Sum256([]byte(verifier))
	q.Set("client_id", client)
	q.Set("redirect_uri", redirect)
	q.Set("state", state)
	q.Set("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:]))
	q.Set("code_challenge_method", "S256")

	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second}
	v := &visit{srv: srv, url: authorize + "?" + q.Encode()}
	srv.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.URL.Query()
		if r.URL.Path != "/callback" || got.Get("state") != state {
			answerPage(w, 400, "확인할 수 없는 요청입니다.")
			return
		}
		if !db.claim(service, v) {
			answerPage(w, 410, "이미 처리한 로그인입니다.")
			return
		}
		defer func() { go srv.Shutdown(context.Background()) }()
		if got.Get("error") != "" || got.Get("code") == "" {
			db.endSignIn(service, v, "허용하지 않아 연결하지 않았습니다")
			answerPage(w, 200, "연결하지 않았습니다. Dayfolio로 돌아가세요.")
			return
		}
		form := url.Values{"code": {got.Get("code")}, "client_id": {client}, "redirect_uri": {redirect}, "code_verifier": {verifier}}
		if service != "slack" {
			form.Set("grant_type", "authorization_code")
		}
		e := db.finishSignIn(service, client, form)
		if e == nil && service == "google" && db.awaited(service, v) {
			// Signing in is all the user does to start syncing.
			e = db.startSync(context.Background(), "google", "")
		}
		if e != nil {
			db.endSignIn(service, v, e.Error())
			answerPage(w, 502, "연결하지 못했습니다. Dayfolio에서 다시 시도하세요.")
			return
		}
		db.endSignIn(service, v, "")
		answerPage(w, 200, "연결했습니다. Dayfolio로 돌아가세요.")
	})
	db.linkMu.Lock()
	db.pending[service] = v
	db.linkMu.Unlock()
	for _, l := range listeners {
		go srv.Serve(l)
	}
	time.AfterFunc(signInLimit, func() {
		if db.claim(service, v) {
			srv.Close()
			db.endSignIn(service, v, "5분 안에 허용하지 않아 취소했습니다")
		}
	})
	return browse(v.url)
}

func browse(url string) error {
	if e := openURL(url); e != nil {
		return fmt.Errorf("브라우저를 열지 못했습니다. ‘주소 복사’를 누르고 브라우저에 직접 붙여 넣으세요. (%w)", e)
	}
	return nil
}

func (db *Store) finishSignIn(service, client string, form url.Values) error {
	db.extMu.RLock()
	defer db.extMu.RUnlock()
	// The lock does not stop syncing, which the user turns on themselves.
	if service != "google" && personalLocked(db.root) {
		return lockMessage
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db.refreshMu.Lock()
	defer db.refreshMu.Unlock()
	g, name, e := tokenRequest(ctx, service, form)
	if e != nil {
		return e
	}
	old, _ := db.linked(service)
	return db.keep(service, link{Method: "oauth", Name: name, Client: client, Page: old.Page, PageTitle: old.PageTitle}, g)
}

// pasted keeps a token the user typed.
func (db *Store) pasted(service, token string) error {
	db.stopSignIn(service)
	db.refreshMu.Lock()
	defer db.refreshMu.Unlock()
	old, _ := db.linked(service)
	return db.keep(service, link{Method: "token", Page: old.Page, PageTitle: old.PageTitle}, grant{Access: token})
}

// unlink deletes the stored tokens and, for a sign-in, asks the service to revoke them. It reports
// false when the service may still hold the permission.
func (db *Store) unlink(ctx context.Context, service string) (bool, error) {
	db.stopSignIn(service)
	db.refreshMu.Lock()
	defer db.refreshMu.Unlock()
	l, ok := db.linked(service)
	if !ok {
		return true, nil
	}
	revoked := true
	// A token the user pasted may be in use elsewhere, so only sign-ins are revoked. Google would take
	// the permission away from the user's other computers as well.
	if l.Method == "oauth" && !l.Expired && service != "google" {
		g, e := db.stored(service)
		revoked = e == nil && !personalLocked(db.root) && revoke(ctx, service, l.Client, g) == nil
	}
	if e := secretDelete(db.root, service); e != nil {
		return false, fmt.Errorf("저장된 로그인 정보를 지우지 못했습니다. %w", e)
	}
	return revoked, db.setLink(service, nil)
}

func revoke(ctx context.Context, service, client string, g grant) error {
	if service == "slack" {
		_, e := slackCall(ctx, "auth.revoke", g.Access, url.Values{})
		return e
	}
	res, e := authClient.PostForm(notionAuth+"/token", url.Values{"token": {g.Refresh}, "token_type_hint": {"refresh_token"}, "client_id": {client}})
	if e != nil {
		return e
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("revoke: %s", res.Status)
	}
	return nil
}

func answerPage(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Dayfolio</title><body style="font:16px system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;color:#142724"><p>%s</p>`, html.EscapeString(message))
}
