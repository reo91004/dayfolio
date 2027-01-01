package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// In Google Drive the journal is a chain of change files that are never altered, in the app's hidden
// folder. The file "root" holds the key and the ID of the first change. Each change is created under
// the ID that the one before it announced, and Drive refuses an ID that is taken. So a change that
// could be created proves that nobody else wrote since this computer last looked.
//
// Now and then one change carries the whole journal, and what came before the previous such change is
// deleted. A computer that needs a deleted change goes on from the newest one that carries everything.

var (
	googleAPI    = "https://www.googleapis.com"
	driveBackoff = time.Second // tests lower it
	// driveCompact is how many changes lie between two that carry everything.
	driveCompact int64 = 200
)

type driveRoot struct {
	ID    string // of the copy
	Key   []byte
	First string // the first change
}

type driveChange struct {
	Seq    int64
	Push   string
	Full   bool     `json:",omitempty"`
	Pushes []string `json:",omitempty"` // the latest requests before a full change
	Items  map[string][]byte
	Next   string // the ID that the following change will have
}

// chain is this computer's place in Google Drive.
type chain struct {
	Root, Born string // the file "root" and when it was made
	Next       string // the change to read next
	Full       int64  // the number of the latest change that carried everything
	Pushes     []string
}

// shortcut: a computer whose last answer was lost sends that text again when it returns after more
// changes than these. A day deleted meanwhile then comes back. Keep them per computer if that happens.
const keptPushes = 500

type driveFile struct {
	ID, Name, CreatedTime, Size string
}

// older decides between two copies that two computers made at the same moment.
func older(id, born, than, thanBorn string) bool {
	return born < thanBorn || born == thanBorn && id < than
}

var (
	errNotFound  = errors.New("Google Drive에서 파일을 찾지 못했습니다")
	errTaken     = errors.New("taken")
	errDriveGone = errors.New("Google Drive에 있던 일지 사본이 지워졌습니다. 동기화를 다시 켜면 이 기기의 일지를 올립니다")
	errMoved     = errors.New("다른 기기에서 먼저 만든 사본으로 옮겼습니다")
	driveClient  = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

// movedDrive says that another computer's copy is older than the one used here.
type movedDrive struct {
	key journalKey
	at  chain
}

func (movedDrive) Error() string { return errMoved.Error() }

// moveTo starts over with that copy. The first exchange with it joins both journals.
func (db *Store) moveTo(was journalKey, m movedDrive) error {
	db.Lock()
	defer db.Unlock()
	if !db.still(was) {
		return errStopped
	}
	if e := db.saveSync(JournalSync{Where: "google", On: true, Key: m.key, Chain: m.at, Parked: db.journal.Parked}); e != nil {
		return e
	}
	return errMoved
}

type drive struct{ db *Store }

// send makes one request with the signed-in account.
func (d drive) send(ctx context.Context, method, address string, header http.Header, body io.Reader, size int64, stale string) (*http.Response, string, error) {
	token, e := d.db.access(ctx, "google", stale)
	if e != nil {
		return nil, "", e
	}
	if token == "" {
		return nil, "", errors.New("Google Drive에 연결되어 있지 않습니다. 다시 연결해 주세요")
	}
	req, e := http.NewRequestWithContext(ctx, method, address, body)
	if e != nil {
		return nil, "", e
	}
	for k, v := range header {
		req.Header[k] = v
	}
	req.ContentLength = size
	req.Header.Set("Authorization", "Bearer "+token)
	res, e := driveClient.Do(req)
	if e != nil {
		return nil, "", errors.New("Google Drive에 연결할 수 없습니다")
	}
	return res, token, nil
}

// call sends a request that can be repeated. A busy Drive is asked again a few times, and a token it
// refuses is renewed once. The caller closes the answer.
func (d drive) call(ctx context.Context, method, path string, header http.Header, body []byte) (*http.Response, error) {
	address := path
	if strings.HasPrefix(path, "/") {
		address = googleAPI + path
	}
	stale, renewed := "", false
	for try := 0; ; {
		res, token, e := d.send(ctx, method, address, header, bytes.NewReader(body), int64(len(body)), stale)
		if e != nil {
			return nil, e
		}
		if res.StatusCode < 300 {
			return res, nil
		}
		if res.StatusCode == 401 && !renewed {
			res.Body.Close()
			stale, renewed = token, true
			continue
		}
		busy, e := driveError(res)
		if try++; !busy || try > 3 {
			return nil, e
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(driveBackoff << (try - 1)):
		}
	}
}

// driveError closes a refused answer and says what it means. A refusal says that nothing was done.
func driveError(res *http.Response) (busy bool, e error) {
	defer res.Body.Close()
	var v struct {
		Error struct {
			Errors []struct{ Reason string }
		}
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&v)
	reason := ""
	if len(v.Error.Errors) > 0 {
		reason = v.Error.Errors[0].Reason
	}
	switch {
	case res.StatusCode == 404:
		return false, errNotFound
	case res.StatusCode == 409:
		return false, errTaken
	case reason == "storageQuotaExceeded":
		return false, refusal("Google Drive의 저장 공간이 가득 찼습니다. 공간을 비운 뒤 다시 시도하세요")
	case res.StatusCode == 429 || reason == "rateLimitExceeded" || reason == "userRateLimitExceeded":
		return true, refusal("Google Drive 요청이 많습니다. 잠시 뒤에 다시 시도하세요")
	case res.StatusCode >= 500:
		return true, errors.New("Google Drive가 응답하지 않습니다. 잠시 뒤에 다시 시도하세요")
	}
	return false, refusal(fmt.Sprintf("Google Drive에서 요청을 거절했습니다 (%d %s)", res.StatusCode, reason))
}

// read decodes an answer of JSON.
func (d drive) read(ctx context.Context, method, path string, header http.Header, body []byte, out any) error {
	ctx, cancel := context.WithTimeout(ctx, transferTime(max(int64(len(body)), vaultText)))
	defer cancel()
	res, e := d.call(ctx, method, path, header, body)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if out != nil && json.NewDecoder(res.Body).Decode(out) != nil {
		return errors.New("Google Drive의 응답을 읽지 못했습니다")
	}
	return nil
}

// list returns the files in the app's folder, all of them or those with this name.
func (d drive) list(ctx context.Context, name string) ([]driveFile, error) {
	q := url.Values{"spaces": {"appDataFolder"}, "pageSize": {"1000"}, "fields": {"nextPageToken,files(id,name,createdTime,size)"}}
	if name != "" {
		q.Set("q", "name='"+name+"'")
	}
	all := []driveFile{}
	for {
		var page struct {
			Files         []driveFile
			NextPageToken string
		}
		if e := d.read(ctx, "GET", "/drive/v3/files?"+q.Encode(), nil, nil, &page); e != nil {
			return nil, e
		}
		all = append(all, page.Files...)
		if page.NextPageToken == "" {
			return all, nil
		}
		q.Set("pageToken", page.NextPageToken)
	}
}

func (d drive) newIDs(ctx context.Context, n int) ([]string, error) {
	var out struct{ IDs []string }
	e := d.read(ctx, "GET", "/drive/v3/files/generateIds?space=appDataFolder&count="+strconv.Itoa(n), nil, nil, &out)
	if e == nil && len(out.IDs) != n {
		e = errors.New("Google Drive의 응답을 읽지 못했습니다")
	}
	return out.IDs, e
}

const multipartLimit = 5 << 20

func metadata(id, name string) []byte {
	m := Obj{"name": name, "parents": []string{"appDataFolder"}}
	if id != "" {
		m["id"] = id
	}
	b, _ := json.Marshal(m)
	return b
}

// create makes a file with an ID of newIDs. It reports errTaken when that ID is in use.
func (d drive) create(ctx context.Context, id, name string, data []byte) (driveFile, error) {
	var out driveFile
	if len(data) > multipartLimit {
		session, e := d.session(ctx, id, name, int64(len(data)))
		if e != nil {
			return out, e
		}
		e = d.read(ctx, "PUT", session, nil, data, &out)
		return out, e
	}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	for _, part := range []struct {
		kind string
		data []byte
	}{{"application/json; charset=UTF-8", metadata(id, name)}, {"application/octet-stream", data}} {
		p, e := w.CreatePart(textproto.MIMEHeader{"Content-Type": {part.kind}})
		if e != nil {
			return out, e
		}
		if _, e = p.Write(part.data); e != nil {
			return out, e
		}
	}
	if e := w.Close(); e != nil {
		return out, e
	}
	header := http.Header{"Content-Type": {"multipart/related; boundary=" + w.Boundary()}}
	e := d.read(ctx, "POST", "/upload/drive/v3/files?uploadType=multipart&fields=id,name,createdTime", header, body.Bytes(), &out)
	return out, e
}

// session starts a resumable upload and returns where the contents go.
func (d drive) session(ctx context.Context, id, name string, size int64) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, transferTime(0))
	defer cancel()
	header := http.Header{"Content-Type": {"application/json; charset=UTF-8"}, "X-Upload-Content-Length": {strconv.FormatInt(size, 10)}}
	res, e := d.call(ctx, "POST", "/upload/drive/v3/files?uploadType=resumable&fields=id,name,createdTime", header, metadata(id, name))
	if e != nil {
		return "", e
	}
	res.Body.Close()
	return res.Header.Get("Location"), nil
}

func (d drive) content(ctx context.Context, id string) (io.ReadCloser, error) {
	res, e := d.call(ctx, "GET", "/drive/v3/files/"+url.PathEscape(id)+"?alt=media", nil, nil)
	if e != nil {
		return nil, e
	}
	return res.Body, nil
}

// fetch reads a file of JSON.
func (d drive) fetch(ctx context.Context, id string, out any) error {
	return d.read(ctx, "GET", "/drive/v3/files/"+url.PathEscape(id)+"?alt=media", nil, nil, out)
}

func (d drive) root(ctx context.Context, id string) (r driveRoot, e error) {
	e = d.fetch(ctx, id, &r)
	return r, e
}

func (d drive) remove(ctx context.Context, id string) error {
	e := d.read(ctx, "DELETE", "/drive/v3/files/"+url.PathEscape(id), nil, nil, nil)
	if e == errNotFound {
		return nil
	}
	return e
}

func oldestRoot(files []driveFile) (found driveFile) {
	for _, f := range files {
		if f.Name == "root" && (found.ID == "" || older(f.ID, f.CreatedTime, found.ID, found.CreatedTime)) {
			found = f
		}
	}
	return found
}

// join finds the copy in the signed-in account's Drive, or makes one.
func (d drive) join(ctx context.Context, s JournalSync) (journalKey, chain, error) {
	if _, ok := d.db.linked("google"); !ok {
		return nil, chain{}, errors.New("먼저 Google Drive에 연결하세요")
	}
	if s.Where == "google" && s.Chain.Root != "" {
		// Another account would not have this file.
		if _, e := d.root(ctx, s.Chain.Root); e != errNotFound {
			return s.Key, s.Chain, e
		}
	}
	files, e := d.list(ctx, "root")
	if e != nil {
		return nil, chain{}, e
	}
	if len(files) == 0 {
		ids, e := d.newIDs(ctx, 2)
		if e != nil {
			return nil, chain{}, e
		}
		b, _ := json.Marshal(driveRoot{ID: id(), Key: newJournalKey(), First: ids[1]})
		made, e := d.create(ctx, ids[0], "root", b)
		if e == errTaken {
			// Nobody else knows this ID, so an earlier try arrived and only its answer was lost.
			e = d.read(ctx, "GET", "/drive/v3/files/"+url.PathEscape(ids[0])+"?fields=id,name,createdTime", nil, nil, &made)
		}
		if e != nil {
			return nil, chain{}, e
		}
		// Another computer may have made one at the same moment.
		if files, e = d.list(ctx, "root"); e != nil {
			return nil, chain{}, e
		}
		files = append(files, made)
	}
	found := oldestRoot(files)
	r, e := d.root(ctx, found.ID)
	return r.Key, chain{Root: found.ID, Born: found.CreatedTime}, e
}

// pull follows the chain from where this computer stopped.
func (d drive) pull(ctx context.Context, s JournalSync) (journalPage, error) {
	page := journalPage{Items: map[string]VaultItem{}, Files: map[string]int64{}, Talks: []string{}, Key: WrappedKey{ID: s.Key.id()}}
	c, seq, vault := s.Chain, s.Seq, s.Vault
	root := func() (driveRoot, error) {
		r, e := d.root(ctx, c.Root)
		if e == errNotFound || e == nil && vault != "" && r.ID != vault {
			e = errDriveGone
		}
		return r, e
	}
	if c.Next == "" {
		r, e := root()
		if e != nil {
			return page, e
		}
		c.Next, vault = r.First, r.ID
	}
	again := ""
	for {
		var ch driveChange
		if e := d.fetch(ctx, c.Next, &ch); e == errNotFound {
			files, e := d.list(ctx, "")
			if e != nil {
				return page, e
			}
			if first := oldestRoot(files); first.ID != "" && older(first.ID, first.CreatedTime, c.Root, c.Born) {
				// The list may still show a copy that was deleted.
				if r, e := d.root(ctx, first.ID); e == nil {
					return page, movedDrive{r.Key, chain{Root: first.ID, Born: first.CreatedTime}}
				} else if e != errNotFound {
					return page, e
				}
			}
			if _, e = root(); e != nil {
				return page, e
			}
			// This is the end of the chain, unless this computer is so far behind that the next change is
			// deleted. Then the newest change that carries everything goes on.
			if full, number := newestFull(files, vault); number > seq {
				// Another computer may have made it after this one asked for it, so it is asked for twice.
				if full == again {
					return page, errors.New("Google Drive에 있는 일지 사본의 일부가 없습니다. 사본을 지우고 동기화를 다시 켜세요")
				}
				again, c.Next = full, full
				continue
			}
			// A writer may have appended the next day between the GET and the listing.
			if slices.ContainsFunc(files, func(f driveFile) bool {
				return f.ID == c.Next && changeNumber(f, "change", vault) == seq+1
			}) {
				if again == c.Next {
					return page, errors.New("Google Drive의 최신 변경을 아직 읽지 못했습니다. 잠시 뒤 다시 동기화합니다")
				}
				again = c.Next
				continue
			}
			for _, f := range files {
				if name, ours := strings.CutPrefix(f.Name, vault+" "); ours {
					page.Files[name], _ = strconv.ParseInt(f.Size, 10, 64)
				} else if name, ours := strings.CutPrefix(f.Name, "paper "+vault+" "); ours {
					page.Talks = append(page.Talks, name)
				}
			}
			break
		} else if e != nil {
			return page, e
		}
		pushes := []string{ch.Push}
		if ch.Full {
			pushes = append(slices.Clone(ch.Pushes), ch.Push)
			c.Full, c.Pushes = ch.Seq, slices.Clone(ch.Pushes)
		}
		for name, data := range ch.Items {
			it := page.Items[name]
			if it.Pushes == nil {
				it.Pushes = map[string]string{}
			}
			for _, p := range pushes {
				it.Pushes[p] = p
			}
			it.Seq, it.Data = ch.Seq, data
			page.Items[name] = it
		}
		seq, c.Next = ch.Seq, ch.Next
		c.Pushes = keep(c.Pushes, ch.Push)
	}
	page.ID, page.Seq, page.Chain = vault, seq, c
	return page, nil
}

// The names of the files besides "root" begin with the ID of the copy they belong to, or with what
// kind of change they are. Two computers that signed in at once may have made two copies.
func changeName(kind, vault string, seq int64) string {
	return kind + " " + vault + " " + strconv.FormatInt(seq, 10)
}

// changeNumber is 0 for a file of another kind or copy.
func changeNumber(f driveFile, kind, vault string) int64 {
	number, ours := strings.CutPrefix(f.Name, kind+" "+vault+" ")
	if !ours {
		return 0
	}
	n, _ := strconv.ParseInt(number, 10, 64)
	return n
}

func newestFull(files []driveFile, vault string) (id string, number int64) {
	for _, f := range files {
		if n := changeNumber(f, "full", vault); n > number {
			id, number = f.ID, n
		}
	}
	return id, number
}

func keep(list []string, push string) []string {
	list = append(slices.Clone(list), push)
	return list[max(0, len(list)-keptPushes):]
}

// add puts a change at the end of the chain. errTaken means that another computer was faster.
func (d drive) add(ctx context.Context, s JournalSync, ch driveChange) (chain, error) {
	ids, e := d.newIDs(ctx, 1)
	if e != nil {
		return s.Chain, e
	}
	ch.Seq, ch.Next = s.Seq+1, ids[0]
	b, e := json.Marshal(ch)
	if e != nil {
		return s.Chain, e
	}
	kind := "change"
	if ch.Full {
		kind = "full"
	}
	if _, e = d.create(ctx, s.Chain.Next, changeName(kind, s.Vault, ch.Seq), b); e != nil {
		return s.Chain, e
	}
	next := s.Chain
	next.Next, next.Pushes = ch.Next, keep(next.Pushes, ch.Push)
	return next, nil
}

func (d drive) push(ctx context.Context, s JournalSync, id string, items []VaultRef, body []byte) (pushed, error) {
	ch := driveChange{Push: id, Items: map[string][]byte{}}
	for _, it := range items {
		ch.Items[it.Name], body = body[:it.Size], body[it.Size:]
	}
	next, e := d.add(ctx, s, ch)
	if e == errTaken {
		return pushed{Seq: s.Seq, Late: len(items), Chain: s.Chain}, nil
	} else if e != nil {
		return pushed{}, e
	}
	out := pushed{Seq: s.Seq + 1, Saved: map[string]int64{}, Chain: next}
	for _, it := range items {
		out.Saved[it.Name] = out.Seq
	}
	return out, nil
}

// compact writes the whole journal into the chain once it has grown, so the older changes can go. It
// runs right after an exchange, when the journal as agreed is the one at the end of the chain.
func (db *Store) compact(ctx context.Context) error {
	db.Lock()
	s := db.journal.copy()
	db.Unlock()
	if s.Where != "google" || !s.On || s.Seq-s.Chain.Full < driveCompact {
		return nil
	}
	list := []journalItem{{Projects: s.Projects, Sections: s.Sections, Goals: s.Goals}}
	for date, v := range s.Entries {
		list = append(list, journalItem{Date: date, Entry: v}) // blank ones say that a day was deleted
	}
	ch := driveChange{Push: id(), Full: true, Pushes: s.Chain.Pushes, Items: map[string][]byte{}}
	for _, v := range list {
		v.V = format(s.Plain[v.Date], v)
		b, _ := json.Marshal(v)
		name := s.Key.itemName(v.Date)
		ch.Items[name] = s.Key.seal(name, b)
	}
	d := drive{db}
	seq := s.Seq + 1
	next, e := d.add(ctx, s, ch)
	if e == errTaken {
		return nil // somebody wrote meanwhile
	} else if e != nil {
		return e
	}
	db.Lock()
	if !db.still(s.Key) {
		db.Unlock()
		return errStopped
	}
	now := db.journal
	now.Seq, now.Chain = seq, next
	now.Chain.Full = seq
	e = db.saveSync(now)
	db.Unlock()
	if e != nil {
		return e
	}
	// A crash from here on leaves older files behind, which the next time removes.
	files, e := d.list(ctx, "")
	if e != nil {
		return e
	}
	previous := int64(0)
	for _, f := range files {
		if n := changeNumber(f, "full", s.Vault); n < seq {
			previous = max(previous, n)
		}
	}
	for _, f := range files {
		if n := max(changeNumber(f, "change", s.Vault), changeNumber(f, "full", s.Vault)); n > 0 && n < previous {
			if e := d.remove(ctx, f.ID); e != nil {
				return e
			}
		}
	}
	return nil
}

// fileTitle is what a file is called in Drive. Versions up to 1.24 delete every file that begins with the ID of the copy
// and that no day uses, so what was said about papers begins with another word.
func fileTitle(vault, name string) string {
	if talksName.MatchString(name) {
		return "paper " + vault + " " + name
	}
	return vault + " " + name
}

func (d drive) putFile(ctx context.Context, vault, name string, size int64, src io.Reader) error {
	ctx, cancel := context.WithTimeout(ctx, transferTime(size))
	defer cancel()
	session, e := d.session(ctx, "", fileTitle(vault, name), size)
	if e != nil {
		return e
	}
	// The contents are read as they go, so a failed upload starts again in the next round.
	res, _, e := d.send(ctx, "PUT", session, nil, src, size, "")
	if e != nil {
		return e
	}
	if res.StatusCode >= 300 {
		_, e = driveError(res)
		return e
	}
	res.Body.Close()
	return nil
}

func (d drive) getFile(ctx context.Context, vault, name string) (io.ReadCloser, error) {
	files, e := d.list(ctx, fileTitle(vault, name))
	if e != nil {
		return nil, e
	}
	if len(files) == 0 {
		return nil, errors.New("Google Drive에 아직 없는 파일입니다")
	}
	return d.content(ctx, files[0].ID)
}

// drop deletes attachments that no day refers to, unless somebody has written since the last look.
func (d drive) drop(ctx context.Context, s JournalSync, unused []VaultRef) error {
	var next driveFile
	if e := d.read(ctx, "GET", "/drive/v3/files/"+url.PathEscape(s.Chain.Next)+"?fields=id", nil, nil, &next); e != errNotFound {
		return e
	}
	files, e := d.list(ctx, "")
	if e != nil {
		return e
	}
	for _, f := range files {
		if slices.ContainsFunc(unused, func(v VaultRef) bool { return s.Vault+" "+v.Name == f.Name }) {
			if e := d.remove(ctx, f.ID); e != nil {
				return e
			}
		}
	}
	return nil
}

func (d drive) dropTalks(ctx context.Context, s JournalSync, names []string) error {
	for _, name := range names {
		files, e := d.list(ctx, fileTitle(s.Vault, name))
		for _, f := range files {
			e = errors.Join(e, d.remove(ctx, f.ID))
		}
		if e != nil {
			return e
		}
	}
	return nil
}

// clear deletes everything in the app's folder, the copies first so that other computers notice. It
// stops when the copy this computer knows is not there: another account or a newer copy would be hit.
func (d drive) clear(ctx context.Context, s JournalSync) error {
	if _, e := d.root(ctx, s.Chain.Root); e == errNotFound {
		return errDriveGone
	} else if e != nil {
		return e
	}
	files, e := d.list(ctx, "")
	if e != nil {
		return e
	}
	slices.SortStableFunc(files, func(a, b driveFile) int {
		if (a.Name == "root") == (b.Name == "root") {
			return 0
		}
		if a.Name == "root" {
			return -1
		}
		return 1
	})
	for _, f := range files {
		if e := d.remove(ctx, f.ID); e != nil {
			return e
		}
	}
	return nil
}
