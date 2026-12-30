package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math/rand"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type stored struct {
	ID, Name, CreatedTime string
	data                  []byte
}

// fakeDrive plays Google's sign-in and the app's hidden folder in Drive.
type fakeDrive struct {
	sync.Mutex
	t          *testing.T
	url        string
	files      map[string]*stored
	sessions   map[string]*stored
	clock, ids int
	challenge  string
	access     string
	email      string
	scope      string
	dead       bool
	revoked    []string
	resumable  int
	// fail answers a request with an error when it returns a status.
	fail func(r *http.Request) (int, string)
	// hide leaves a file out of lists, which may be behind.
	hide func(f *stored) bool
}

func (f *fakeDrive) named(prefix string) (out []*stored) {
	f.Lock()
	defer f.Unlock()
	for _, v := range f.files {
		if strings.HasPrefix(v.Name, prefix) {
			out = append(out, v)
		}
	}
	return out
}

func (f *fakeDrive) put(w http.ResponseWriter, v *stored) {
	if f.files[v.ID] != nil {
		w.WriteHeader(409)
		return
	}
	f.clock++
	v.CreatedTime = fmt.Sprintf("2026-01-01T00:00:%09d.000Z", f.clock)
	f.files[v.ID] = v
	json.NewEncoder(w).Encode(Obj{"id": v.ID, "name": v.Name, "createdTime": v.CreatedTime})
}

func (f *fakeDrive) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, e := io.ReadAll(r.Body)
	if e != nil {
		return
	}
	f.Lock()
	defer f.Unlock()
	if f.fail != nil {
		if status, reason := f.fail(r); status != 0 {
			w.WriteHeader(status)
			json.NewEncoder(w).Encode(Obj{"error": Obj{"errors": []Obj{{"reason": reason}}}})
			return
		}
	}
	q := r.URL.Query()
	switch r.URL.Path {
	case "/token":
		form, _ := url.ParseQuery(string(body))
		if form.Get("client_secret") != "test-secret" || form.Get("client_id") != "test-client" {
			f.t.Error("wrong client", form)
		}
		if form.Get("grant_type") == "authorization_code" {
			sum := sha256.Sum256([]byte(form.Get("code_verifier")))
			if form.Get("code") != "good-code" || base64.RawURLEncoding.EncodeToString(sum[:]) != f.challenge {
				f.t.Error("bad code exchange", form)
			}
		} else if f.dead {
			w.WriteHeader(400)
			json.NewEncoder(w).Encode(Obj{"error": "invalid_grant"})
			return
		}
		claims, _ := json.Marshal(Obj{"email": f.email})
		out := Obj{"access_token": f.access, "expires_in": 3600, "scope": f.scope, "id_token": "x." + base64.RawURLEncoding.EncodeToString(claims) + ".y"}
		if form.Get("grant_type") == "authorization_code" {
			out["refresh_token"] = "secret-refresh"
		}
		json.NewEncoder(w).Encode(out)
		return
	case "/revoke":
		form, _ := url.ParseQuery(string(body))
		f.revoked = append(f.revoked, form.Get("token"))
		return
	}
	if r.Header.Get("Authorization") != "Bearer "+f.access {
		w.WriteHeader(401)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/drive/v3/files/")
	switch {
	case r.URL.Path == "/drive/v3/files/generateIds":
		ids := []string{}
		n, _ := strconv.Atoi(q.Get("count"))
		for range n {
			f.ids++
			ids = append(ids, "id"+strconv.Itoa(f.ids))
		}
		json.NewEncoder(w).Encode(Obj{"ids": ids})
	case r.URL.Path == "/drive/v3/files":
		if q.Get("spaces") != "appDataFolder" {
			f.t.Error("outside the app's folder")
		}
		list := []Obj{}
		for _, k := range slices.Sorted(maps.Keys(f.files)) {
			v := f.files[k]
			want := q.Get("q") == "" || q.Get("q") == "name='"+v.Name+"'"
			if want && (f.hide == nil || !f.hide(v)) {
				list = append(list, Obj{"id": v.ID, "name": v.Name, "createdTime": v.CreatedTime, "size": strconv.Itoa(len(v.data))})
			}
		}
		from, _ := strconv.Atoi(q.Get("pageToken"))
		from = min(from, len(list)) // files may have gone since the last page
		to := min(from+3, len(list))
		out := Obj{"files": list[from:to]}
		if to < len(list) {
			out["nextPageToken"] = strconv.Itoa(to)
		}
		json.NewEncoder(w).Encode(out)
	case strings.HasPrefix(r.URL.Path, "/drive/v3/files/"):
		v := f.files[id]
		switch {
		case v == nil:
			w.WriteHeader(404)
		case r.Method == "DELETE":
			delete(f.files, id)
			w.WriteHeader(204)
		case q.Get("alt") == "media":
			w.Write(v.data)
		default:
			json.NewEncoder(w).Encode(Obj{"id": v.ID, "name": v.Name, "createdTime": v.CreatedTime})
		}
	case r.URL.Path == "/upload/drive/v3/files" && r.Method == "POST":
		var meta struct {
			ID, Name string
			Parents  []string
		}
		var data []byte
		if q.Get("uploadType") == "multipart" {
			_, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			parts := multipart.NewReader(bytes.NewReader(body), params["boundary"])
			p, e := parts.NextPart()
			check(f.t, e)
			check(f.t, json.NewDecoder(p).Decode(&meta))
			p, e = parts.NextPart()
			check(f.t, e)
			data, _ = io.ReadAll(p)
			if len(data) > multipartLimit {
				f.t.Error("too large for one request")
			}
		} else {
			check(f.t, json.Unmarshal(body, &meta))
		}
		if !slices.Equal(meta.Parents, []string{"appDataFolder"}) {
			f.t.Error("outside the app's folder", meta)
		}
		if meta.ID == "" {
			f.ids++
			meta.ID = "id" + strconv.Itoa(f.ids)
		}
		v := &stored{ID: meta.ID, Name: meta.Name, data: data}
		if q.Get("uploadType") == "multipart" {
			f.put(w, v)
			return
		}
		f.resumable++
		f.ids++
		key := "/upload/session/" + strconv.Itoa(f.ids)
		f.sessions[key] = v
		w.Header().Set("Location", f.url+key)
	case f.sessions[r.URL.Path] != nil:
		v := f.sessions[r.URL.Path]
		delete(f.sessions, r.URL.Path)
		v.data = body
		f.put(w, v)
	default:
		f.t.Error("unknown request", r.Method, r.URL)
		w.WriteHeader(400)
	}
}

type google struct {
	*fakeDrive
	opened chan *url.URL
}

func fakeGoogle(t *testing.T) google {
	f := &fakeDrive{t: t, files: map[string]*stored{}, sessions: map[string]*stored{}, access: "secret-access", email: "me@example.org", scope: "openid " + driveScope}
	srv := httptest.NewServer(f)
	f.url = srv.URL
	g := google{f, make(chan *url.URL, 8)}
	api, auth, oauth, client, secret, open, wait, every := googleAPI, googleAuth, googleOAuth, googleClientID, googleClientSecret, openURL, driveBackoff, driveCompact
	googleAPI, googleAuth, googleOAuth, googleClientID, googleClientSecret, driveBackoff = srv.URL, srv.URL+"/auth", srv.URL, "test-client", "test-secret", time.Millisecond
	openURL = func(s string) error {
		u, e := url.Parse(s)
		check(t, e)
		f.Lock()
		f.challenge = u.Query().Get("code_challenge")
		f.Unlock()
		g.opened <- u
		return nil
	}
	t.Cleanup(func() {
		srv.Close()
		googleAPI, googleAuth, googleOAuth, googleClientID, googleClientSecret, openURL, driveBackoff, driveCompact = api, auth, oauth, client, secret, open, wait, every
	})
	return g
}

// computer is one with a journal. It waits for the background work before the test ends.
func computer(t *testing.T) *Store {
	d := fixture(t)
	t.Cleanup(func() {
		_ = d.pauseSync()
		d.sync.text.Lock()
		d.sync.files.Lock()
	})
	return d
}

// press is the button that signs in. It returns what the browser is told.
func (g google) press(t *testing.T, d *Store) string {
	t.Helper()
	_, e := api(t, d, "connect", Request{Where: "google"})
	check(t, e)
	_, page := answer(t, <-g.opened, url.Values{"code": {"good-code"}})
	waitFiles(d)
	return page
}
func (g google) signIn(t *testing.T, d *Store) {
	t.Helper()
	if page := g.press(t, d); !strings.Contains(page, "연결했습니다.") || !d.journal.On {
		t.Fatal(page, linkOf(d, "google"))
	}
}

func same(t *testing.T, list ...*Store) {
	t.Helper()
	for i, d := range list {
		if !sameState(d.s, list[0].s) {
			t.Fatalf("device %d differs: %v / %v", i, d.s.Entries, list[0].s.Entries)
		}
	}
}

func work(t *testing.T, d *Store, day, text string) {
	t.Helper()
	write(t, d, day, func(v *Entry) { v.Work = text })
}

func syncOnce(t *testing.T, d *Store) {
	t.Helper()
	check(t, d.syncNow(context.Background()))
	waitFiles(d)
}

func TestDriveSharesTextAndFiles(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	work(t, a, sample, "비밀 실험 기록")
	a.Lock()
	check(t, a.attach(sample, "paper", "secret-paper.pdf", strings.NewReader("private bytes"), 50))
	a.Unlock()
	work(t, b, "2026-07-02", "다른 기기의 글")

	_, e := api(t, a, "connect", Request{Where: "google"})
	check(t, e) // the journal is locked, which does not stop syncing
	u := <-g.opened
	q := u.Query()
	if q.Get("scope") != "openid email "+driveScope || q.Get("access_type") != "offline" || q.Get("prompt") != "consent" || q.Get("code_challenge_method") != "S256" || !strings.HasPrefix(q.Get("redirect_uri"), "http://127.0.0.1:") {
		t.Fatal(u)
	}
	answer(t, u, url.Values{"code": {"good-code"}})
	waitFiles(a)
	g.signIn(t, b)
	exchangeAll(t, a, b)
	same(t, a, b)
	if l := linkOf(b, "google"); l["method"] != "oauth" || l["name"] != "me@example.org" || b.linkInfo()["googleSignIn"] != true {
		t.Fatal(l)
	}
	info := b.syncInfo()
	if info["where"] != "google" || info["on"] != true || info["error"] != "" || len(b.s.Entries) != 2 {
		t.Fatal(info, b.s.Entries)
	}
	doc := b.s.Entries[sample].Files[0]
	check(t, verifyObject(b.file("", doc), doc))
	if len(g.named(a.journal.Vault+" ")) != 1 {
		t.Fatal("the attachment is not under the name of its copy")
	}
	for _, v := range g.named("") {
		for _, s := range []string{"비밀", "private bytes", "secret-paper", doc.SHA, sample} {
			if v.Name != "root" && (bytes.Contains(v.data, []byte(s)) || strings.Contains(v.Name, s)) {
				t.Errorf("%q is readable in %s", s, v.Name)
			}
		}
	}

	// Both write on the same day, and one removes the attachment and another day.
	work(t, a, sample, "비밀 실험 기록\n연구실에서")
	write(t, b, sample, func(v *Entry) { v.Work = "비밀 실험 기록\n집에서"; v.Files = nil })
	work(t, a, "2026-07-02", "")
	exchangeAll(t, a, b)
	same(t, a, b)
	if got := b.s.Entries[sample]; got.Work != "비밀 실험 기록\n연구실에서\n집에서" || len(got.Files) != 0 || len(b.s.Entries) != 1 {
		t.Fatal(b.s.Entries)
	}
	if len(g.named(a.journal.Vault+" ")) != 0 {
		t.Fatal("the removed attachment is still in Drive")
	}

	// After the copy is deleted the others stop instead of filling it again.
	_, e = a.syncAPI(context.Background(), Request{Op: "clear", Where: "google"})
	check(t, e)
	if len(g.named("")) != 0 || a.journal.On {
		t.Fatal(g.named(""))
	}
	if e = b.syncNow(context.Background()); !errors.Is(e, errDriveGone) || b.journal.On || len(b.s.Entries) != 1 {
		t.Fatal(e)
	}
	_, e = b.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	_, e = a.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	exchangeAll(t, a, b)
	same(t, a, b)

	// Disconnecting turns syncing off first and leaves the other computers signed in.
	out, e := api(t, a, "disconnect", Request{Where: "google"})
	check(t, e)
	if a.journal.On || out["revoked"] != true || len(g.revoked) != 0 || linkOf(a, "google")["method"] != "" || len(a.s.Entries) != 1 {
		t.Fatal(out, g.revoked)
	}
	if _, e = a.syncAPI(context.Background(), Request{Op: "on", Where: "google"}); e == nil {
		t.Fatal("on without an account")
	}
}

// Three computers write and sync at the same time. Answers get lost, Drive is busy now and then, and
// the chain is compacted all the time. In the end all have the same journal and nothing is missing.
func TestDriveNeverLosesText(t *testing.T) {
	seed := time.Now().UnixNano()
	r := rand.New(rand.NewSource(seed))
	g := fakeGoogle(t)
	driveCompact = 4
	list := []*Store{computer(t), computer(t), computer(t)}
	for _, d := range list {
		g.signIn(t, d)
	}
	calm := driveClient.Transport
	driveClient.Transport = lossy{http.DefaultTransport, func() bool { return rand.Intn(25) == 0 }}
	defer func() { driveClient.Transport = calm }()
	g.fail = func(*http.Request) (int, string) {
		if rand.Intn(30) == 0 {
			return 503, "backendError"
		}
		return 0, ""
	}
	var running sync.WaitGroup
	days := []string{"2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"}
	written := map[string]bool{}
	for i := range 200 {
		d := list[r.Intn(3)]
		day := days[r.Intn(4)]
		word := fmt.Sprintf("<%d>", i)
		switch n := r.Intn(4); n {
		case 0:
			written[word] = true
			write(t, d, day, func(v *Entry) { v.Work = strings.TrimLeft(v.Work+"\n"+word, "\n") })
		case 1:
			written[word] = true
			write(t, d, day, func(v *Entry) { v.Tasks = append(v.Tasks, Task{Text: word}) })
		default:
			running.Add(1)
			go func() {
				defer running.Done()
				_ = d.syncNow(context.Background())
			}()
			time.Sleep(time.Duration(r.Intn(10)) * time.Millisecond)
		}
	}
	running.Wait()
	for _, d := range list {
		waitFiles(d)
	}
	driveClient.Transport = calm
	g.Lock()
	g.fail = nil
	g.Unlock()
	exchangeAll(t, list...)
	fresh := computer(t)
	g.signIn(t, fresh)
	list = append(list, fresh)
	for i, d := range list {
		if !sameState(d.s, list[0].s) {
			t.Fatalf("seed %d: device %d differs: %v / %v", seed, i, d.s.Entries, list[0].s.Entries)
		}
	}
	all := ""
	for _, v := range list[0].s.Entries {
		all += v.Work
		for _, x := range v.Tasks {
			all += x.Text
		}
	}
	for w := range written {
		if strings.Count(all, w) != 1 {
			t.Errorf("seed %d: %s is there %d times", seed, w, strings.Count(all, w))
		}
	}
	if len(g.named("root")) != 1 || list[0].journal.Seq < 2*driveCompact {
		t.Fatal("seed", seed, "nothing was compacted")
	}
}

// loseCreate loses the answer to the next change that Drive takes.
type loseCreate struct{ armed *bool }

func (l loseCreate) RoundTrip(r *http.Request) (*http.Response, error) {
	res, e := http.DefaultTransport.RoundTrip(r)
	if e == nil && *l.armed && r.Method == "POST" && r.URL.Path == "/upload/drive/v3/files" {
		*l.armed = false
		res.Body.Close()
		return nil, io.ErrUnexpectedEOF
	}
	return res, e
}

// A laptop closes right after sending. What others made of that text since is not a conflict, even
// when the chain was compacted meanwhile.
func TestDriveLostAnswer(t *testing.T) {
	for _, every := range []int64{200, 3} {
		g := fakeGoogle(t)
		driveCompact = every
		a, b := computer(t), computer(t)
		work(t, a, sample, "처음")
		g.signIn(t, a)
		g.signIn(t, b)
		armed := true
		driveClient.Transport = loseCreate{&armed}
		work(t, a, sample, "둘째")
		if a.syncNow(context.Background()) == nil {
			t.Fatal("no answer was lost")
		}
		driveClient.Transport = nil
		for i := range 12 {
			syncOnce(t, b)
			work(t, b, sample, fmt.Sprint("둘째 고침 ", i))
			syncOnce(t, b)
		}
		write(t, a, sample, func(v *Entry) { v.Learn = "그동안 쓴 글" })
		exchangeAll(t, a, b)
		same(t, a, b)
		if got := a.s.Entries[sample]; got.Work != "둘째 고침 11" || got.Learn != "그동안 쓴 글" || len(a.journal.Sent) != 0 {
			t.Fatal(every, got, a.journal.Sent)
		}
	}
}

func TestDriveCatchesUpAfterCompaction(t *testing.T) {
	g := fakeGoogle(t)
	driveCompact = 3
	a, b := computer(t), computer(t)
	work(t, a, sample, "지울 날")
	work(t, a, "2026-07-02", "남을 날")
	g.signIn(t, a)
	g.signIn(t, b)
	work(t, b, "2026-07-05", "멀리서 쓴 글")
	work(t, a, sample, "")
	for i := range 30 {
		work(t, a, "2026-07-03", fmt.Sprint("고침 ", i))
		syncOnce(t, a)
	}
	if n := len(g.named("change ")); n > 9 {
		t.Fatal("old changes are kept", n)
	}
	exchangeAll(t, b, a)
	c := computer(t)
	g.signIn(t, c)
	same(t, a, b, c)
	if len(a.s.Entries) != 3 || a.s.Entries["2026-07-03"].Work != "고침 29" {
		t.Fatal(a.s.Entries)
	}
}

// Another computer adds the next change, one that carries everything, between the question for it and the list.
func TestDriveChangeArrivesWhileLooking(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	g.signIn(t, a)
	g.signIn(t, b)
	work(t, a, sample, "먼저")
	exchangeAll(t, a, b)
	driveCompact = 1
	check(t, b.compact(context.Background()))
	next, asked := a.journal.Chain.Next, 0
	g.Lock()
	if !strings.HasPrefix(g.files[next].Name, "full ") {
		t.Fatal(g.files[next].Name)
	}
	g.fail = func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/"+next) {
			if asked++; asked == 1 {
				return 404, "notFound"
			}
		}
		return 0, ""
	}
	g.Unlock()
	syncOnce(t, a)
	same(t, a, b)
	if asked != 2 {
		t.Fatal(asked)
	}
}

// The computer that compacts can stop after any of its steps.
func TestDriveCompactionStopsHalfway(t *testing.T) {
	steps := map[string]func(*http.Request, *int) bool{
		"the full change": func(r *http.Request, seen *int) bool {
			if r.Method == "POST" && r.URL.Path == "/upload/drive/v3/files" {
				*seen++
			}
			return *seen > 1 // the first one is the ordinary change
		},
		"the delete": func(r *http.Request, _ *int) bool { return r.Method == "DELETE" },
	}
	for step, stops := range steps {
		g := fakeGoogle(t)
		driveCompact = 3
		a, b := computer(t), computer(t)
		g.signIn(t, a)
		g.signIn(t, b)
		failed := false
		for i := range 12 {
			seen, stopped := 0, false
			g.Lock()
			g.fail = func(r *http.Request) (int, string) {
				if stopped = stopped || stops(r, &seen); stopped {
					return 400, "stopped"
				}
				return 0, ""
			}
			g.Unlock()
			work(t, a, fmt.Sprintf("2026-07-%02d", i+1), "글")
			failed = a.syncNow(context.Background()) != nil || failed
			waitFiles(a)
		}
		g.Lock()
		g.fail = nil
		g.Unlock()
		if !failed {
			t.Fatal(step, "never failed")
		}
		exchangeAll(t, a, b)
		for i := range 8 {
			work(t, b, fmt.Sprintf("2026-08-%02d", i+1), "뒤")
			syncOnce(t, b)
		}
		exchangeAll(t, a, b)
		c := computer(t)
		g.signIn(t, c)
		same(t, a, b, c)
		if len(c.s.Entries) != 20 || len(g.named("change ")) > 9 {
			t.Fatal(step, len(c.s.Entries), len(g.named("change ")))
		}
	}
}

// Two computers sign in at the same moment, before either copy shows in the other's list.
func TestDriveFirstSignInTwice(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	work(t, a, sample, "a의 글")
	work(t, b, sample, "b의 글")
	g.signIn(t, a)
	g.hide = func(v *stored) bool { return v.Name == "root" && v.data != nil && v.ID == a.journal.Chain.Root }
	g.signIn(t, b)
	work(t, b, "2026-07-02", "b만의 글")
	syncOnce(t, b)
	if len(g.named("root")) != 2 {
		t.Fatal("no second copy to settle")
	}
	g.Lock()
	g.hide = nil
	g.Unlock()
	exchangeAll(t, a, b)
	same(t, a, b)
	got := a.s.Entries[sample].Work
	if b.journal.Chain.Root != a.journal.Chain.Root || !strings.Contains(got, "a의 글") || !strings.Contains(got, "b의 글") || len(a.s.Entries) != 2 {
		t.Fatal(a.s.Entries)
	}
}

func TestDriveRefusals(t *testing.T) {
	g := fakeGoogle(t)
	a := computer(t)
	work(t, a, sample, "글")

	g.scope = "openid email"
	if page := g.press(t, a); strings.Contains(page, "연결했습니다.") || a.journal.On || !strings.Contains(linkOf(a, "google")["error"].(string), "체크") || len(g.named("")) != 0 {
		t.Fatal(page, linkOf(a, "google"))
	}
	g.scope = driveScope

	// A full Drive turns the first sign-in into an error that stays with the account.
	full := func(r *http.Request) (int, string) {
		if strings.HasPrefix(r.URL.Path, "/upload/") {
			return 403, "storageQuotaExceeded"
		}
		return 0, ""
	}
	g.fail = full
	g.press(t, a)
	if a.journal.On || !strings.Contains(linkOf(a, "google")["error"].(string), "저장 공간") {
		t.Fatal(linkOf(a, "google"))
	}
	// Turning it on fails for the same reason, which stays on the page beside the way to sign in again.
	a.linkMu.Lock()
	delete(a.failed, "google")
	a.linkMu.Unlock()
	if _, e := a.syncAPI(context.Background(), Request{Op: "on", Where: "google"}); e == nil || linkOf(a, "google")["error"] != e.Error() {
		t.Fatal(e, linkOf(a, "google"))
	}
	g.fail = nil
	check(t, a.startSync(context.Background(), "google", ""))
	if linkOf(a, "google")["error"] != "" {
		t.Fatal(linkOf(a, "google"))
	}
	g.fail = full
	work(t, a, sample, "글 둘")
	if e := a.syncNow(context.Background()); e == nil || !strings.Contains(e.Error(), "저장 공간") || len(a.journal.Sent) != 0 {
		t.Fatal(e, a.journal.Sent)
	}

	// A busy Drive is asked again.
	tries := 0
	g.fail = func(*http.Request) (int, string) {
		if tries++; tries <= 2 {
			return 403, "userRateLimitExceeded"
		}
		return 0, ""
	}
	syncOnce(t, a)

	// A token that Drive refuses is renewed, and a dead permission asks to connect again.
	g.fail = nil
	g.access = "secret-second"
	work(t, a, sample, "글 셋")
	syncOnce(t, a)
	g.dead, g.access = true, "secret-third"
	work(t, a, sample, "글 넷")
	if e := a.syncNow(context.Background()); e == nil || !strings.Contains(e.Error(), "다시 연결") || linkOf(a, "google")["expired"] != true || a.s.Entries[sample].Work != "글 넷" {
		t.Fatal(e)
	}
	g.dead = false
	at := a.journal.Chain.Next
	if page := g.press(t, a); !strings.Contains(page, "연결했습니다.") || a.journal.Seq != 5 || a.journal.Chain.Next == at {
		t.Fatal(page, a.journal.Seq)
	}

	// Another account is another journal.
	g.files = map[string]*stored{}
	g.email = "other@example.org"
	g.press(t, a)
	if a.journal.Seq != 2 || len(g.named("root")) != 1 {
		t.Fatal(a.journal.Seq)
	}
}

// Turning syncing off while the user signs in again counts, however late the answer comes.
func TestDriveOffWhileSigningIn(t *testing.T) {
	g := fakeGoogle(t)
	a := computer(t)
	work(t, a, sample, "글")
	g.signIn(t, a)
	off := func() {
		_, e := a.syncAPI(context.Background(), Request{Op: "off"})
		check(t, e)
	}
	var changes atomic.Int32
	a.changed = func() { changes.Add(1) }
	// First while the permission is fetched, then while Drive is asked for the journal.
	for _, path := range []string{"/token", "/files"} {
		check(t, a.startSync(context.Background(), "google", ""))
		waitFiles(a)
		g.fail = func(r *http.Request) (int, string) {
			if strings.HasSuffix(r.URL.Path, path) && linkOf(a, "google")["pending"] == true {
				if e := a.connect(context.Background(), "google"); e == nil {
					t.Error("a second sign-in took the place of the one being finished")
				}
				off()
			}
			return 0, ""
		}
		changes.Store(0)
		g.press(t, a)
		for n := 0; changes.Load() < 4 && n < 500; n++ { // taken up, turned off, noted, ended
			time.Sleep(10 * time.Millisecond)
		}
		a.Lock()
		on := a.journal.On
		a.Unlock()
		if l := linkOf(a, "google"); on || changes.Load() < 4 || l["pending"] != false || !strings.Contains(l["error"].(string), "취소") {
			t.Fatal(path, on, changes.Load(), l)
		}
		g.Lock()
		g.fail = nil
		g.Unlock()
	}
}

func TestDriveLargeDay(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	work(t, a, sample, strings.Repeat("긴 글 ", 700000))
	g.signIn(t, a)
	g.signIn(t, b)
	same(t, a, b)
	if g.resumable == 0 {
		t.Fatal("not sent in the way for large files")
	}
}

// inProcess hands requests for the lab server straight to it, without a port.
type inProcess struct{ h *Hub }

func (p inProcess) RoundTrip(r *http.Request) (*http.Response, error) {
	w := httptest.NewRecorder()
	in := r.Clone(r.Context())
	in.RemoteAddr = "127.0.0.1:1"
	p.h.ServeHTTP(w, in)
	return w.Result(), nil
}

// lab gives a computer an account with a password on a lab server.
func lab(t *testing.T, d *Store) (*Hub, string) {
	t.Helper()
	book, e := newHost("127.0.0.1", "Owner")
	check(t, e)
	h, e := openHub(t.TempDir(), "Owner", book.Client.Token)
	check(t, e)
	c, e := hubClient(hubName, "127.0.0.1:"+hubPort, book.Client.Cert, nil)
	check(t, e)
	c.Transport = inProcess{h}
	// A second device of that account: the server computer's own token cannot sign out.
	paired, _, e := h.apply(HubRequest{Op: "pair"}, book.Client.Token, nil)
	check(t, e)
	token := id() + id()
	_, _, e = h.apply(HubRequest{Op: "join", Secret: token, Invite: paired["invite"].(string)}, "", nil)
	check(t, e)
	book.Client.Token = token
	check(t, d.configureHub(RoomBook{Client: book.Client}))
	me := call(t, d, Request{Op: "get"})["me"].(string)
	call(t, d, Request{Op: "password", Peer: me, Password: "correct horse"})
	return h, me
}

func TestDriveAndLabServer(t *testing.T) {
	g := fakeGoogle(t)
	a := computer(t)
	work(t, a, sample, "처음")
	_, me := lab(t, a)
	turnOn(t, a, "")
	labKey := a.journal.Key

	g.signIn(t, a)
	google := a.journal.Key
	if a.journal.Where != "google" || google.id() == labKey.id() || a.journal.Seq != 2 {
		t.Fatal(a.journal)
	}
	// The lab account's password locks the lab's key and never Google's.
	b := computer(t)
	g.signIn(t, b)
	call(t, a, Request{Op: "password", Peer: me, Password: "another password"})
	if a.journal.Key.id() != google.id() || a.journal.at("").Key.id() != labKey.id() {
		t.Fatal("a key was replaced")
	}
	// Going back needs no password, and a day removed meanwhile does not return from the lab's copy.
	work(t, a, "2026-07-02", "곧 지울 날")
	turnOn(t, a, "")
	exchangeAll(t, a)
	_, e := a.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	exchangeAll(t, a, b)
	work(t, a, "2026-07-02", "")
	work(t, a, sample, "Google에서")
	exchangeAll(t, a, b)
	for _, where := range []string{"", "google"} {
		_, e = a.syncAPI(context.Background(), Request{Op: "on", Where: where})
		check(t, e)
		exchangeAll(t, a)
		if a.journal.Where != where || a.s.Entries[sample].Work != "Google에서" || len(a.s.Entries) != 1 {
			t.Fatal(where, a.s.Entries)
		}
	}
	call(t, a, Request{Op: "signout"})
	if a.journal.Where != "google" || !a.journal.On {
		t.Fatal("signing out of the lab stopped Google Drive")
	}
	same(t, a, b)

	lab(t, a)
	if a.journal.Where != "google" {
		t.Fatal("signing in to the lab replaced Google Drive")
	}
	turnOn(t, a, "")
	if a.journal.Where != "" || a.journal.Key.id() == google.id() || a.s.Entries[sample].Work != "Google에서" {
		t.Fatal(a.journal, a.s.Entries)
	}
}

// A server that went back to 1.5 drops the key from the account. The same key can be set again.
func TestServerForgotTheKey(t *testing.T) {
	a := computer(t)
	work(t, a, sample, "글")
	h, me := lab(t, a)
	turnOn(t, a, "")
	key := a.journal.Key
	h.Lock()
	p := h.db.Passwords[me]
	p.Journal = WrappedKey{}
	h.db.Passwords[me] = p
	h.Unlock()
	work(t, a, sample, "글 둘")
	if e := a.syncNow(context.Background()); e == nil || !strings.Contains(e.Error(), "비밀번호를 다시 정하세요") || a.journal.Key.id() != key.id() {
		t.Fatal(e)
	}
	other := computer(t)
	check(t, other.configureHub(RoomBook{Client: a.hub()}))
	denied(t, other, Request{Op: "password", Peer: me, Password: "another password"})
	seq := a.journal.Seq
	call(t, a, Request{Op: "password", Peer: me, Password: "correct horse"})
	syncOnce(t, a)
	if a.journal.Seq != seq+1 || a.journal.Key.id() != key.id() {
		t.Fatal(a.journal.Seq, seq)
	}
}

func TestSyncDialogShowsAnotherAccount(t *testing.T) {
	a := computer(t)
	lab(t, a)
	a.Lock()
	seen := a.account()
	a.Unlock()
	lab(t, a) // another window signed in elsewhere
	for _, op := range []string{"on", "off", "clear"} {
		if _, e := a.syncAPI(context.Background(), Request{Op: op, Account: seen}); e == nil || !strings.Contains(e.Error(), "바뀌었습니다") {
			t.Fatal(op, e)
		}
	}
	_, e := a.syncAPI(context.Background(), Request{Op: "on", Account: a.syncInfo()["account"].(string)})
	check(t, e)
}

func TestOldServerNeedsAnUpdate(t *testing.T) {
	for _, said := range []string{"지원하지 않는 서버 작업입니다", "비밀번호는 8자 이상으로 정하세요"} {
		a := computer(t)
		lab(t, a)
		ep := a.hub()
		c, e := hubClient(hubName, "127.0.0.1:"+hubPort, ep.Cert, nil)
		check(t, e)
		c.Transport = answers(said)
		if _, e = ep.ask(context.Background(), HubRequest{Op: "journal"}, nil, 0, &journalPage{}); e == nil || !strings.Contains(e.Error(), "업데이트") {
			t.Fatal(e)
		}
	}
}

type answers string

func (a answers) RoundTrip(*http.Request) (*http.Response, error) {
	b, _ := json.Marshal(Obj{"error": string(a)})
	return &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(b))}, nil
}

func TestBackupAndRestoreMessages(t *testing.T) {
	db := fixture(t)
	db.Lock()
	check(t, db.attach(sample, "note", "빠진.md", strings.NewReader("x"), 50))
	db.Unlock()
	check(t, os.Remove(db.file("", db.s.Entries[sample].Files[0])))
	_, e := db.setPersonalLock(false)
	check(t, e)
	db.p.Backup = t.TempDir()
	if _, e = api(t, db, "backup", Request{Remote: true}); e == nil || !strings.Contains(e.Error(), "서버 전송 실패") || !strings.Contains(e.Error(), "빠진.md") {
		t.Fatal(e)
	}
	seen := db.s.Rev
	work(t, db, sample, "다른 창")
	r := httptest.NewRequest("POST", "/api/restore?rev="+seen, strings.NewReader("zip"))
	if _, e = (&App{Store: db}).execute("restore", r); e == nil || !strings.Contains(e.Error(), "확인하는 동안") {
		t.Fatal(e)
	}
}

// Whoever forgot the lab's password deletes the lab's copy, also while the journal belongs to Drive.
func TestClearingTheLabCopyKeepsDrive(t *testing.T) {
	g := fakeGoogle(t)
	a := computer(t)
	work(t, a, sample, "글")
	lab(t, a)
	turnOn(t, a, "")
	old := a.journal.Vault
	g.signIn(t, a)
	files, root := len(g.named("")), a.journal.Chain.Root
	for _, op := range []Request{{Op: "off"}, {Op: "clear"}} {
		_, e := a.syncAPI(context.Background(), op)
		check(t, e)
	}
	if len(g.named("")) != files || a.journal.Where != "google" || a.journal.Chain.Root != root {
		t.Fatal(g.named(""), a.journal)
	}
	turnOn(t, a, "")
	if a.journal.Vault == old || a.journal.Vault == "" {
		t.Fatal("the lab's copy is still there")
	}
	_, e := a.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	syncOnce(t, a)
	if a.journal.Chain.Root != root || len(a.s.Entries) != 1 {
		t.Fatal(a.journal, a.s.Entries)
	}
}

// Another computer may have deleted the copy and made a new one since this one last looked.
func TestClearSparesANewerCopy(t *testing.T) {
	g := fakeGoogle(t)
	a, b := computer(t), computer(t)
	work(t, a, sample, "글")
	g.signIn(t, a)
	g.signIn(t, b)
	_, e := a.syncAPI(context.Background(), Request{Op: "clear", Where: "google"})
	check(t, e)
	_, e = a.syncAPI(context.Background(), Request{Op: "on", Where: "google"})
	check(t, e)
	files := len(g.named(""))
	if _, e = b.syncAPI(context.Background(), Request{Op: "clear", Where: "google"}); !errors.Is(e, errDriveGone) || b.journal.On || len(g.named("")) != files {
		t.Fatal(e, len(g.named("")), files)
	}
	syncOnce(t, a)
}

// Signing out while an exchange waits for its answer must not block either of them.
func TestSignOutDuringAnExchange(t *testing.T) {
	g := fakeGoogle(t)
	a := computer(t)
	work(t, a, sample, "글")
	g.signIn(t, a)
	waiting, goOn := make(chan bool), make(chan bool)
	g.Lock()
	g.fail = func(r *http.Request) (int, string) {
		if r.Method == "POST" && strings.HasPrefix(r.URL.Path, "/upload/") {
			g.fail = nil
			waiting <- true
			<-goOn
		}
		return 0, ""
	}
	g.Unlock()
	work(t, a, sample, "글 둘")
	synced, out := make(chan error, 1), make(chan error, 1)
	go func() { synced <- a.syncNow(context.Background()) }()
	<-waiting
	go func() { _, e := api(t, a, "disconnect", Request{Where: "google"}); out <- e }()
	time.Sleep(20 * time.Millisecond)
	close(goOn)
	for _, done := range []chan error{synced, out} {
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatal("they wait for each other")
		}
	}
	if a.journal.On || a.s.Entries[sample].Work != "글 둘" {
		t.Fatal(a.journal, a.s.Entries)
	}
}
