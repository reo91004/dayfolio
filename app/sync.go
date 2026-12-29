package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// JournalSync is this computer's side of a journal that one person's devices share through their
// server. It is off until the user turns it on. The whole journal stays on every device.
type JournalSync struct {
	On    bool
	Key   journalKey
	Vault string // the server's copy that the rest belongs to
	Seq   int64  // its last change that this computer has seen
	Seqs  map[string]int64
	// The journal as this computer and the server last agreed on it.
	Projects []Project
	Entries  map[string]Entry
	// Requests without an answer yet. Each may still have changed the server's copy.
	Sent []journalPush
}
type journalPush struct {
	ID    string
	Items []journalItem
}

// journalItem is one day, or the list of projects when it has no date.
type journalItem struct {
	Date     string
	Entry    Entry
	Projects []Project
}

func (s JournalSync) copy() JournalSync {
	s.Seqs, s.Entries = maps.Clone(s.Seqs), maps.Clone(s.Entries)
	if s.Seqs == nil {
		s.Seqs, s.Entries = map[string]int64{}, map[string]Entry{}
	}
	return s
}

// fresh keeps only the key. The next exchange then joins both journals and removes nothing.
func (s JournalSync) fresh() JournalSync { return JournalSync{Key: s.Key} }

// arrived returns the last value of this computer that the server took for an item, although the
// answer got lost. What others wrote after it is then a change of that value. It is known now, so
// it no longer counts as sent without an answer.
func (s *JournalSync) arrived(date string, pushes map[string]string) (last journalItem, ok bool) {
	for _, id := range pushes {
		n := slices.IndexFunc(s.Sent, func(p journalPush) bool { return p.ID == id })
		if n < 0 {
			continue
		}
		dated := func(v journalItem) bool { return v.Date == date }
		if i := slices.IndexFunc(s.Sent[n].Items, dated); i >= 0 {
			last, ok = s.Sent[n].Items[i], true
		}
		s.Sent = slices.Clone(s.Sent)
		for i := range n + 1 {
			s.Sent[i].Items = slices.DeleteFunc(slices.Clone(s.Sent[i].Items), dated)
		}
		s.Sent = slices.DeleteFunc(s.Sent, func(p journalPush) bool { return len(p.Items) == 0 })
		break // the others are requests of other devices
	}
	return last, ok
}

func (k journalKey) itemName(date string) string {
	if date == "" {
		return k.name("projects")
	}
	return k.name("day " + date)
}
func (k journalKey) fileName(sha string) string { return k.name("file " + sha) }

// syncing is what the running program knows. Everything but the locks is guarded by the journal lock.
type syncing struct {
	text    sync.Mutex // one exchange at a time
	files   sync.Mutex // one round of attachments at a time
	timer   *time.Timer
	own     bool // the exchange itself is changing the journal
	tried   time.Time
	last    time.Time
	err     string
	fileErr string
	stored  map[string]int64 // attachments on the server
	missing map[string]bool  // attachments that have not arrived here
}

const syncDelay = 10 * time.Second
const syncRetry = 5 * time.Minute

func (db *Store) saveSync(s JournalSync) error {
	if e := saveConfig(db.path("sync.json"), s); e != nil {
		return e
	}
	news := s.On != db.journal.On || (s.Key == nil) != (db.journal.Key == nil)
	db.journal = s
	if news {
		db.changed()
	}
	return nil
}

// syncSoon collects the changes of the next seconds into one exchange. Nothing runs without a change.
// The caller holds the journal lock.
func (db *Store) syncSoon(d time.Duration) {
	if db.journal.On && !db.sync.own && db.sync.timer == nil {
		db.sync.timer = time.AfterFunc(d, func() { _ = db.syncNow(context.Background()) })
	}
}

// syncInfo is what the window shows. The caller holds the journal lock.
func (db *Store) syncInfo() Obj {
	last, missing := "", []string{}
	if !db.sync.last.IsZero() {
		last = db.sync.last.Format(time.RFC3339)
	}
	for sha := range db.sync.missing {
		missing = append(missing, sha)
	}
	slices.Sort(missing)
	text := db.sync.err
	if text == "" {
		text = db.sync.fileErr
	}
	return Obj{"on": db.journal.On, "key": len(db.journal.Key) > 0, "error": text, "last": last, "missing": missing, "limit": shareFileLimit}
}

func (db *Store) syncAPI(ctx context.Context, v Request) (Obj, error) {
	var e error
	switch v.Op {
	case "on":
		e = db.startSync(ctx, v.Password)
	case "off":
		e = db.pauseSync()
	case "now":
		e = db.syncNow(ctx)
	case "look":
		// The window came to the front. The user may have written on another device.
		db.Lock()
		if db.journal.On && time.Since(db.sync.tried) > 30*time.Second {
			go db.syncNow(context.Background())
		}
		db.Unlock()
	case "clear":
		e = db.clearVault(ctx)
	default:
		e = errors.New("잘못된 요청입니다")
	}
	if e != nil {
		return nil, e
	}
	db.Lock()
	defer db.Unlock()
	out := Obj{"sync": db.syncInfo()}
	if v.Op == "on" {
		out["state"] = db.s
	}
	return out, nil
}

func (db *Store) hub() Endpoint {
	db.shareMu.Lock()
	defer db.shareMu.Unlock()
	return db.sharing.Client
}

// journalPage is the server's answer to "journal".
type journalPage struct {
	ID    string
	Seq   int64
	More  bool
	Items map[string]VaultItem
	Files map[string]int64
	Key   WrappedKey
}

var errNoKey = errors.New("이 기기에서 일지를 열려면 비밀번호가 필요합니다")

func (db *Store) startSync(ctx context.Context, password string) error {
	ep := db.hub()
	if ep.Token == "" {
		return errors.New("먼저 로그인하세요")
	}
	db.Lock()
	key := db.journal.Key
	db.Unlock()
	if key == nil {
		var page journalPage
		if _, e := ep.ask(ctx, HubRequest{Op: "journal", Since: 1 << 62}, nil, 0, &page); e != nil {
			return e
		}
		if page.Key.ID == "" {
			return errors.New("이 계정에는 아직 비밀번호가 없습니다. 공동 공간의 서버 연결에서 먼저 정하세요")
		}
		if password == "" {
			return errNoKey
		}
		var e error
		if key, e = page.Key.unwrap(password); e != nil {
			return e
		}
	}
	db.Lock()
	// The journal as it was before anything from the server came in.
	before, _ := json.Marshal(db.s)
	e := atom(db.path("history", "before-sync-"+time.Now().Format("20060102-150405")+".json"), before)
	if e == nil {
		s := db.journal
		s.On, s.Key = true, key
		e = db.saveSync(s)
	}
	db.Unlock()
	if e != nil {
		return e
	}
	if e = db.syncNow(ctx); e != nil {
		return errors.Join(e, db.pauseSync())
	}
	return nil
}

// pauseSync turns syncing off on this computer. Turning it on again continues where it stopped.
func (db *Store) pauseSync() error {
	db.Lock()
	defer db.Unlock()
	s := db.journal
	s.On = false
	db.sync.err, db.sync.fileErr = "", ""
	return db.saveSync(s)
}

func (db *Store) clearVault(ctx context.Context) error {
	ep := db.hub()
	var page journalPage
	if _, e := ep.ask(ctx, HubRequest{Op: "journal", Since: 1 << 62}, nil, 0, &page); e != nil {
		return e
	}
	if _, _, e := ep.remote(ctx, HubRequest{Op: "journal-clear", Vault: page.ID}, nil, 0); e != nil {
		return e
	}
	return db.stopSync("", false)
}

// stopSync turns syncing off and forgets the server's copy. The journal itself is not touched.
func (db *Store) stopSync(reason string, forgetKey bool) error {
	db.Lock()
	defer db.Unlock()
	s := db.journal.fresh()
	if forgetKey {
		s.Key = nil
	}
	db.sync.err, db.sync.fileErr, db.sync.missing = reason, "", nil
	return db.saveSync(s)
}

// syncNow exchanges the text at once and leaves the attachments to the background.
func (db *Store) syncNow(ctx context.Context) error {
	db.sync.text.Lock()
	defer db.sync.text.Unlock()
	db.Lock()
	if db.sync.timer != nil {
		db.sync.timer.Stop()
		db.sync.timer = nil
	}
	if !db.journal.On {
		db.Unlock()
		return nil
	}
	db.sync.tried = time.Now()
	db.Unlock()
	e := db.exchange(ctx)
	db.Lock()
	old := db.sync.err
	switch {
	case !db.journal.On: // stopped meanwhile, and the reason is already set
	case e == nil:
		db.sync.err, db.sync.last = "", time.Now()
	default:
		db.sync.err = e.Error()
		if len(db.unsent()) > 0 {
			db.syncSoon(syncRetry)
		}
	}
	news := old != db.sync.err
	db.Unlock()
	if news {
		db.changed()
	}
	if e == nil {
		go db.syncFiles()
	}
	return e
}

func (db *Store) exchange(ctx context.Context) error {
	ep := db.hub()
	for range 5 {
		if e := db.pull(ctx, ep); e != nil {
			return e
		}
		for {
			sent, late, e := db.push(ctx, ep)
			if e != nil {
				return e
			}
			if late {
				break // another device was faster
			}
			if !sent {
				return nil
			}
		}
	}
	return errors.New("다른 기기가 동시에 저장하고 있습니다. 잠시 뒤에 다시 맞춥니다")
}

var errStopped = errors.New("동기화를 멈췄습니다")

// still reports whether the exchange that started with this key may go on. The caller holds the lock.
func (db *Store) still(key journalKey) bool {
	return db.journal.On && bytes.Equal(db.journal.Key, key)
}

// pull brings in what other devices changed. All pages are read before anything is applied, because
// a day can name a project from a later page.
func (db *Store) pull(ctx context.Context, ep Endpoint) error {
	db.Lock()
	key, vault, seq := db.journal.Key, db.journal.Vault, db.journal.Seq
	db.Unlock()
	items, page := map[string]VaultItem{}, journalPage{More: true}
	for page.More {
		page = journalPage{}
		if _, e := ep.ask(ctx, HubRequest{Op: "journal", Since: seq}, nil, 0, &page); e != nil {
			return e
		}
		if page.Key.ID != key.id() {
			e := errors.New("다른 기기에서 비밀번호를 새로 정했습니다. 동기화를 다시 켜고 새 비밀번호를 입력하세요")
			return errors.Join(e, db.stopSync(e.Error(), true))
		}
		if vault == "" {
			vault = page.ID
		}
		if page.ID != vault || page.Seq < seq {
			e := errors.New("서버에 있던 일지 사본이 지워졌습니다. 동기화를 다시 켜면 이 기기의 일지를 올립니다")
			return errors.Join(e, db.stopSync(e.Error(), false))
		}
		maps.Copy(items, page.Items)
		seq = page.Seq
	}
	type change struct {
		journalItem
		pushes map[string]string
	}
	got := []change{}
	for name, it := range items {
		b, e := key.open(name, it.Data)
		if e != nil {
			return e
		}
		var v journalItem
		if json.Unmarshal(b, &v) != nil {
			return errSealed
		}
		got = append(got, change{v, it.Pushes})
	}
	db.Lock()
	defer db.Unlock()
	if !db.still(key) {
		return errStopped
	}
	db.sync.stored = page.Files
	s, n := db.journal.copy(), db.clone()
	for _, v := range got {
		mine, arrived := s.arrived(v.Date, v.pushes)
		if v.Date == "" {
			base := s.Projects
			if arrived {
				base = mine.Projects
			} else if s.Vault == "" {
				base = db.untouchedProjects()
			}
			n.Projects = mergeProjects(base, n.Projects, v.Projects)
			s.Projects = v.Projects
			continue
		}
		base := s.Entries[v.Date]
		if arrived {
			base = mine.Entry
		}
		n.put(v.Date, mergeEntry(base, n.Entries[v.Date], v.Entry))
		s.Entries[v.Date] = v.Entry
	}
	n.dropUnknownProjects()
	for name, it := range items {
		s.Seqs[name] = it.Seq
	}
	s.Vault, s.Seq = vault, seq
	if !sameState(n, db.s) {
		db.sync.own = true
		e := db.commit(n)
		db.sync.own = false
		if e != nil {
			return e
		}
	}
	return db.saveSync(s)
}

// untouchedProjects are those that every new journal starts with and no day here uses. A device
// that joins must not bring them back after they were deleted.
func (db *Store) untouchedProjects() []Project {
	return slices.DeleteFunc(slices.Clone(firstProjects), func(p Project) bool {
		for _, v := range db.s.Entries {
			if slices.Contains(v.Projects, p.ID) {
				return true
			}
		}
		return false
	})
}
func sameState(a, b State) bool {
	return slices.Equal(a.Projects, b.Projects) && maps.EqualFunc(a.Entries, b.Entries, sameEntry)
}

// unsent lists what the server does not have yet. Projects go alone and first, so that no other
// device meets a day with a project it does not know. The caller holds the journal lock.
func (db *Store) unsent() []journalItem {
	if !slices.Equal(db.s.Projects, db.journal.Projects) {
		return []journalItem{{Projects: db.s.Projects}}
	}
	out := []journalItem{}
	for d, v := range db.s.Entries {
		if !sameEntry(v, db.journal.Entries[d]) {
			out = append(out, journalItem{Date: d, Entry: v})
		}
	}
	for d, v := range db.journal.Entries {
		if _, here := db.s.Entries[d]; !here && !v.blank() {
			out = append(out, journalItem{Date: d})
		}
	}
	slices.SortFunc(out, func(a, b journalItem) int { return strings.Compare(b.Date, a.Date) })
	return out
}

// push offers a batch of changes. The server refuses those that another device changed since.
func (db *Store) push(ctx context.Context, ep Endpoint) (sent, late bool, e error) {
	db.Lock()
	s, key := db.journal.copy(), db.journal.Key
	list := db.unsent()
	q, body := HubRequest{Op: "journal-put", Vault: s.Vault, Push: id()}, []byte{}
	for i, v := range list {
		b, _ := json.Marshal(v)
		name := key.itemName(v.Date)
		b = key.seal(name, b)
		if i == 500 || i > 0 && len(body)+len(b) > vaultPage {
			list = list[:i]
			break
		}
		q.Items = append(q.Items, VaultRef{Name: name, Seq: s.Seqs[name], Size: int64(len(b))})
		body = append(body, b...)
	}
	if len(list) > 0 {
		s.Sent = append(slices.Clone(s.Sent), journalPush{q.Push, list})
		e = db.saveSync(s)
	}
	db.Unlock()
	if len(list) == 0 || e != nil {
		return false, false, e
	}
	var out struct {
		Seq   int64
		Saved map[string]int64
		Late  int
	}
	_, e = ep.ask(ctx, q, bytes.NewReader(body), int64(len(body)), &out)
	db.Lock()
	defer db.Unlock()
	if !db.still(key) {
		return false, false, errStopped
	}
	s = db.journal.copy()
	if no := refusal(""); errors.As(e, &no) {
		s.Sent = slices.DeleteFunc(slices.Clone(s.Sent), func(p journalPush) bool { return p.ID == q.Push })
		return false, false, errors.Join(e, db.saveSync(s))
	} else if e != nil {
		return false, false, e
	}
	for _, v := range list {
		name := key.itemName(v.Date)
		n, ok := out.Saved[name]
		if !ok {
			continue
		}
		s.Seqs[name] = n
		if v.Date == "" {
			s.Projects = v.Projects
		} else {
			s.Entries[v.Date] = v.Entry
		}
	}
	// Nobody else wrote in between, so there is nothing to ask for again.
	if out.Seq == s.Seq+int64(len(out.Saved)) {
		s.Seq = out.Seq
	}
	// A request that is still on its way can no longer change anything that this one changed.
	if out.Late == 0 {
		s.Sent = nil
	}
	return true, out.Late > 0, db.saveSync(s)
}

// syncFiles moves attachments after the text, one at a time. Only what a day refers to is kept.
func (db *Store) syncFiles() {
	if !db.sync.files.TryLock() {
		return // the round in progress looks again before it ends
	}
	defer db.sync.files.Unlock()
	tried := map[string]bool{}
	var trouble error
	for {
		db.Lock()
		on, key, vault, seq := db.journal.On, db.journal.Key, db.journal.Vault, db.journal.Seq
		used, missing, todo := map[string]bool{}, map[string]bool{}, []File{}
		if on {
			for _, v := range db.s.Entries {
				for _, f := range v.Files {
					name := key.fileName(f.SHA)
					if used[name] {
						continue
					}
					used[name] = true
					_, there := db.sync.stored[name]
					_, e := os.Stat(db.file("", f))
					if e != nil {
						missing[f.SHA] = true
					}
					if there == (e != nil) && !tried[f.SHA] && f.Size <= shareFileLimit {
						todo = append(todo, f)
					}
				}
			}
		}
		unused := []VaultRef{}
		for name := range db.sync.stored {
			if !used[name] {
				unused = append(unused, VaultRef{Name: name})
			}
		}
		news := !maps.Equal(missing, db.sync.missing)
		db.sync.missing = missing
		settled := len(db.unsent()) == 0
		if len(todo) == 0 {
			text := ""
			if trouble != nil {
				text = trouble.Error()
			}
			news = news || text != db.sync.fileErr
			db.sync.fileErr = text
		}
		db.Unlock()
		if news {
			db.changed()
		}
		if !on {
			return
		}
		ep := db.hub()
		if len(todo) == 0 {
			if settled && len(unused) > 0 {
				ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
				defer cancel()
				_, _, _ = ep.remote(ctx, HubRequest{Op: "journal-drop", Vault: vault, Since: seq, Items: unused[:min(len(unused), 1000)]}, nil, 0)
			}
			return
		}
		for _, f := range todo {
			db.Lock()
			on = db.still(key)
			db.Unlock()
			if !on {
				break
			}
			tried[f.SHA] = true
			move := db.sendFile
			if missing[f.SHA] {
				move = db.fetchFile
			}
			if e := move(ep, key, vault, f); e != nil {
				trouble = e
				if e.Error() == errVault.Error() {
					return
				}
			}
		}
	}
}

func (db *Store) sendFile(ep Endpoint, key journalKey, vault string, f File) error {
	path := db.file("", f)
	if e := verifyObject(path, f); e != nil {
		return e
	}
	src, e := os.Open(path)
	if e != nil {
		return e
	}
	defer src.Close()
	ref := VaultRef{Name: key.fileName(f.SHA), Size: sealedSize(f.Size)}
	if _, _, e = ep.remote(context.Background(), HubRequest{Op: "journal-file-put", Vault: vault, Items: []VaultRef{ref}}, key.sealFile(f.SHA, src), ref.Size); e != nil {
		return e
	}
	db.Lock()
	defer db.Unlock()
	db.sync.stored[ref.Name] = ref.Size
	return nil
}

func (db *Store) fetchFile(ep Endpoint, key journalKey, vault string, f File) error {
	ctx, cancel := context.WithTimeout(context.Background(), transferTime(f.Size))
	defer cancel()
	r, e := ep.ask(ctx, HubRequest{Op: "journal-file", Vault: vault, Items: []VaultRef{{Name: key.fileName(f.SHA)}}}, nil, 0, nil)
	if e != nil {
		return e
	}
	defer r.Close()
	temp := db.path(".receiving")
	os.Remove(temp) // from a program that ended in the middle
	defer os.Remove(temp)
	n, sha, e := writeBlob(temp, key.openFile(f.SHA, r), f.Size)
	if e != nil || n != f.Size || sha != f.SHA {
		return errors.New("첨부 파일을 끝까지 받지 못했습니다. " + f.Name)
	}
	db.Lock()
	defer db.Unlock()
	// The day may have changed while the file was on its way.
	for _, v := range db.s.Entries {
		if slices.ContainsFunc(v.Files, func(x File) bool { return x.SHA == f.SHA }) {
			_, e = db.place(temp, f)
			break
		}
	}
	return e
}

// finishSync sends the last changes and attachments before the program ends, unless the server takes too long.
func (db *Store) finishSync(limit time.Duration) {
	db.Lock()
	on, text := db.journal.On, len(db.unsent()) > 0
	online := db.sync.err == "" && !db.sync.last.IsZero()
	db.Unlock()
	if !on || !text && !online {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		if text && db.syncNow(ctx) != nil {
			return
		}
		db.syncFiles()
		db.sync.files.Lock() // a round that was already running
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
