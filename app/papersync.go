package main

// What a person asked about papers and had translated goes to their other computers beside the journal, with all that
// was said of one paper in one sealed file. A file is never altered: a computer that has something new writes another
// one with everything it knows of the paper, and then deletes those that it had read into it. So no computer can write
// over another, and what two of them wrote at once is joined, in any order, by whoever reads both.

import (
	"bytes"
	"cmp"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// talks is all that a computer has of a paper besides its journal.
type talks struct {
	Chats    map[string]chat `json:"chats,omitempty"`
	Pages    map[string]said `json:"pages,omitempty"`
	Passages map[string]said `json:"passages,omitempty"`
	// Translations made until then were removed, together with the paper.
	Reset int64 `json:"reset,omitempty"`
}

// said is one translation and when it was made, in milliseconds.
type said struct {
	Text string `json:"text"`
	At   int64  `json:"at"`
}

// UnmarshalJSON also reads the plain text that versions up to 1.24 stored.
func (s *said) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		s.At = 1
		return json.Unmarshal(b, &s.Text)
	}
	type plain said
	return json.Unmarshal(b, (*plain)(s))
}

func inTime(a, b message) int {
	return cmp.Or(cmp.Compare(a.At, b.At), cmp.Compare(b.Role, a.Role), cmp.Compare(a.Text, b.Text)) // you before ai
}

// join puts two versions of a conversation together. The result is the same whichever comes first.
func (a chat) join(b chat) chat {
	if a.Gone || b.Gone {
		return chat{Gone: true}
	}
	out := chat{Tool: a.Tool, Saved: max(a.Saved, b.Saved), Temp: a.Temp && b.Temp}
	if b.Saved > a.Saved || b.Saved == a.Saved && b.Tool > a.Tool {
		out.Tool = b.Tool
	}
	out.Messages = slices.Concat(a.Messages, b.Messages)
	slices.SortStableFunc(out.Messages, inTime)
	out.Messages = slices.CompactFunc(out.Messages, func(x, y message) bool { return inTime(x, y) == 0 })
	return out
}

var tempLifetime = 7 * 24 * time.Hour

// over tells that the week of a temporary question has ended. Nothing has to say so to the other computers.
func (a chat) over() bool {
	return a.Temp && time.Since(time.UnixMilli(a.Saved)) > tempLifetime
}

func (a talks) join(b talks) talks {
	out := talks{map[string]chat{}, map[string]said{}, map[string]said{}, max(a.Reset, b.Reset)}
	maps.Copy(out.Chats, a.Chats)
	for id, c := range b.Chats {
		if had, ok := out.Chats[id]; ok {
			c = had.join(c)
		}
		out.Chats[id] = c
	}
	latest := func(to map[string]said, lists ...map[string]said) {
		for _, list := range lists {
			for k, v := range list {
				if had := to[k]; v.At > out.Reset && (v.At > had.At || v.At == had.At && v.Text > had.Text) {
					to[k] = v
				}
			}
		}
	}
	latest(out.Pages, a.Pages, b.Pages)
	latest(out.Passages, a.Passages, b.Passages)
	return out
}

func alike(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return bytes.Equal(x, y)
}

func (a talks) pack() []byte {
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	json.NewEncoder(z).Encode(a)
	z.Close()
	return b.Bytes()
}

func unpackTalks(b []byte) (a talks, e error) {
	z, e := gzip.NewReader(bytes.NewReader(b))
	if e == nil {
		e = json.NewDecoder(z).Decode(&a)
	}
	return a, e
}

// talksKnown is what this computer knows about the files of a paper at one place. It lies beside the conversations, so
// both are lost or put back together, and what the place has more is then read again.
type talksKnown struct {
	Place string
	Read  []string // the files that the conversations here include
	Sent  string   // stamp of the conversations when the place had all of them
	Reset int64    // as in talks
}

const talksKnownFile = "synced.json"

func knownTalks(dir string) (k talksKnown) {
	_ = readConfig(filepath.Join(dir, talksKnownFile), &k) // without it everything is read again
	return k
}

// talksStamp changes whenever something about a paper does. It is empty when there is nothing.
func talksStamp(dir string) string {
	all := ""
	files, _ := os.ReadDir(dir)
	for _, f := range files {
		if info, e := f.Info(); e == nil && (paperChat.MatchString(f.Name()) || f.Name() == translationFile || f.Name() == passageFile) {
			all += fmt.Sprintln(f.Name(), info.ModTime().UnixNano(), info.Size())
		}
	}
	if n := knownTalks(dir).Reset; n > 0 {
		all += fmt.Sprint(n)
	}
	if all == "" {
		return ""
	}
	return digest(all)
}

// talksOf reads what is here of a paper. whole is false when a file is damaged. The caller holds db.talks.
func talksOf(dir string) (v talks, whole bool) {
	v, whole = talks{Chats: map[string]chat{}, Reset: knownTalks(dir).Reset}, true
	for _, c := range chatFiles(dir) {
		if whole = whole && c.Broken == ""; c.Broken != "" || c.over() {
			continue
		}
		c.Session, c.Told = "", nil // of this computer
		if had, ok := v.Chats[c.ID]; ok {
			c.chat = had.join(c.chat)
		}
		v.Chats[c.ID] = c.chat
	}
	for file, to := range map[string]*map[string]said{translationFile: &v.Pages, passageFile: &v.Passages} {
		b, e := os.ReadFile(filepath.Join(dir, file))
		if e == nil {
			e = json.Unmarshal(b, to)
		}
		whole = whole && (e == nil || os.IsNotExist(e))
	}
	return v.join(talks{}), whole
}

// takeTalks stores what the other computers have more. A session of a tool does not know what was said elsewhere, so
// the next question starts another one, which is told the conversation. The caller holds db.talks.
func (db *Store) takeTalks(sha string, mine, all talks) error {
	dir := db.path("assistant", "papers", sha)
	for id, c := range all.Chats {
		had, here := mine.Chats[id]
		if here && alike(had, c) {
			continue
		}
		temp := c.Temp
		if here && len(had.Messages) == len(c.Messages) {
			local, e := db.loadChat(talkKey(sha, id, had.Temp))
			if e != nil {
				return e
			}
			if local.Tool == c.Tool {
				c.Session, c.Told = local.Session, local.Told
			}
		}
		if e := db.saveChat(talkKey(sha, id, temp), c); e != nil {
			return e
		}
		if !temp {
			if e := os.Remove(db.chatFile(talkKey(sha, id, true))); e != nil && !os.IsNotExist(e) {
				return e
			}
		}
	}
	for file, v := range map[string][2]map[string]said{translationFile: {mine.Pages, all.Pages}, passageFile: {mine.Passages, all.Passages}} {
		if alike(v[0], v[1]) {
			continue
		}
		b, e := json.Marshal(v[1])
		if e = errors.Join(e, atom(filepath.Join(dir, file), b)); e != nil {
			return e
		}
	}
	if all.Reset != mine.Reset {
		k := knownTalks(dir)
		k.Reset = all.Reset
		return saveConfig(filepath.Join(dir, talksKnownFile), k)
	}
	return nil
}

// How tables of contents look is the same on every computer. It goes the same way, as the only page of a paper that is
// none, and the page of the app knows what it says (outline.js).
const looksPaper = "000000000000"

func (db *Store) looks() string {
	return translated[int](db.path("assistant", "papers", looksPaper), translationFile)[1]
}

func (db *Store) keepLooks(text string) error {
	if len(text) > 4096 || !json.Valid([]byte(text)) {
		return errors.New("요청 내용을 확인해 주세요")
	}
	db.talks.Lock()
	e := keepTranslation(db.path("assistant", "papers", looksPaper), translationFile, 1, text)
	db.talks.Unlock()
	if e == nil {
		db.talksLater()
	}
	return e
}

var errTalkGone = errors.New("다른 기기에서 지운 대화입니다. 새 대화로 물어보세요")

// talkHere is the key of a conversation that can have been temporary when it was opened. The caller holds db.talks.
func (db *Store) talkHere(key string) string {
	kept := strings.Replace(key, "/temp-", "/chat-", 1)
	if _, e := os.Stat(db.chatFile(kept)); e == nil {
		return kept
	}
	return key
}

// saveTalk stores a conversation that a message was added to. Meanwhile another computer can have said more in it, moved
// it to the conversations, or deleted it.
func (db *Store) saveTalk(key string, c chat) error {
	db.talks.Lock()
	defer db.talks.Unlock()
	key = db.talkHere(key)
	now, e := db.loadChat(key)
	if e != nil {
		return e
	}
	if now.Gone {
		return errTalkGone
	}
	all := now.join(c).Messages
	if len(all) != len(c.Messages) {
		c.Session, c.Told = "", nil
	}
	c.Messages, c.Saved = all, time.Now().UnixMilli()
	return db.saveChat(key, c)
}

// dropTalk deletes a conversation and leaves a mark, which tells the other computers. A missing file tells them nothing.
func (db *Store) dropTalk(sha, id string) error {
	db.talks.Lock()
	defer db.talks.Unlock()
	kept, temp := talkKey(sha, id, false), talkKey(sha, id, true)
	_, a := os.Stat(db.chatFile(kept))
	_, b := os.Stat(db.chatFile(temp))
	if os.IsNotExist(a) && os.IsNotExist(b) {
		return nil // nothing was said yet
	}
	if e := db.saveChat(kept, chat{Gone: true}); e != nil {
		return e
	}
	if e := os.Remove(db.chatFile(temp)); e != nil && !os.IsNotExist(e) {
		return e
	}
	return nil
}

// dropTranslations deletes the translations of a paper that left the journal, here and on the other computers, also
// those that have not come here yet. What is translated later stays.
func (db *Store) dropTranslations(sha string) {
	db.talks.Lock()
	defer db.talks.Unlock()
	dir := db.path("assistant", "papers", sha)
	if _, e := os.Stat(dir); os.IsNotExist(e) {
		return // nothing was ever asked about it here
	}
	k := knownTalks(dir)
	k.Reset = max(k.Reset, time.Now().UnixMilli())
	for _, file := range []string{translationFile, passageFile} {
		for _, v := range translations[string](dir, file) {
			k.Reset = max(k.Reset, v.At)
		}
	}
	if saveConfig(filepath.Join(dir, talksKnownFile), k) != nil {
		return // they are still here, and the next time tries again
	}
	os.Remove(filepath.Join(dir, translationFile))
	os.Remove(filepath.Join(dir, passageFile))
}

// Record pending work before the answer returns, including when the user closes the app straight away.
func (db *Store) talksLater() {
	db.Lock()
	defer db.Unlock()
	db.sync.talksDue = db.journal.On
	db.syncSoon(syncDelay)
}

// The name of a file tells its paper to nobody without the key: that of the paper, and one of its own.
var talksName = regexp.MustCompile(`^[a-f0-9]{64}-[a-f0-9]{32}$`)

// talksListed is nil when the place cannot keep such files.
func talksListed(names []string) map[string]bool {
	if names == nil {
		return nil
	}
	list := map[string]bool{}
	for _, name := range names {
		if talksName.MatchString(name) {
			list[name] = true
		}
	}
	return list
}

// syncTalks exchanges what was said about papers, after the text of the journal. Only one runs at a time.
func (db *Store) syncTalks(ctx context.Context) {
	db.Lock()
	s, listed := db.journal, db.sync.talks
	if !s.On || listed == nil || s.Vault == "" {
		db.Unlock()
		return
	}
	db.sync.talksDue = false
	files, here := map[string][]string{}, map[string]bool{looksPaper: true}
	for name := range listed {
		files[name[:64]] = append(files[name[:64]], name)
	}
	for _, v := range db.s.Entries {
		for _, f := range v.Files {
			here[f.SHA[:min(12, len(f.SHA))]] = true
		}
	}
	db.Unlock()
	// What is left of a paper that went is told once more, without its translations.
	dirs, _ := os.ReadDir(db.path("assistant", "papers"))
	for _, d := range dirs {
		if !here[d.Name()] && paperID.MatchString(d.Name()) && knownTalks(db.path("assistant", "papers", d.Name())).Place == s.Vault {
			here[d.Name()] = true
		}
	}
	var trouble error
	for _, sha := range slices.Sorted(maps.Keys(here)) {
		item := s.Key.name("paper " + sha)
		if ctx.Err() != nil {
			trouble = ctx.Err()
			break
		}
		if e := db.syncTalk(ctx, db.remoteFor(s), s, sha, item, files[item]); e == errStopped {
			return
		} else if e != nil {
			trouble = e
		}
	}
	text := ""
	if trouble != nil {
		text = trouble.Error()
	}
	db.Lock()
	if !db.still(s.Key) {
		db.Unlock()
		return
	}
	news := text != db.sync.talkErr
	db.sync.talkErr = text
	if trouble != nil {
		db.sync.talksDue = true
	}
	if db.sync.talksDue {
		db.syncSoon(syncRetry)
	}
	db.Unlock()
	if news {
		db.changed()
	}
}

// syncTalk exchanges what was said about one paper. names are its files at the place.
func (db *Store) syncTalk(ctx context.Context, at journalPlace, s JournalSync, sha, item string, names []string) error {
	dir := db.path("assistant", "papers", sha)
	db.talks.Lock()
	k, stamp := knownTalks(dir), talksStamp(dir)
	if k.Place != s.Vault {
		k = talksKnown{Place: s.Vault}
	}
	// A missing or rolled-back local file is not a deletion. Reconcile against the
	// published copy before replacing it. Explicit deletions have their own markers.
	reconcile := k.Sent != "" && stamp != k.Sent
	fresh := func(name string) bool { return !slices.Contains(k.Read, name) }
	if !reconcile && !slices.ContainsFunc(names, fresh) && (stamp == "" || stamp == k.Sent && len(names) > 0) {
		db.talks.Unlock()
		return nil
	}
	db.talks.Unlock()

	var trouble error
	got, read := []talks{}, []string{}
	for _, name := range names {
		if reconcile || fresh(name) {
			v, e := getTalks(ctx, at, s, name)
			if e != nil {
				trouble = e // it stays, and is read another time
				continue
			}
			got = append(got, v)
		}
		read = append(read, name)
	}

	db.Lock()
	on := db.still(s.Key)
	db.Unlock()
	if !on {
		return errStopped
	}
	db.talks.Lock()
	mine, _ := talksOf(dir)
	stamp = talksStamp(dir)
	sent, all := stamp == k.Sent && slices.ContainsFunc(read, func(name string) bool { return !fresh(name) }), mine
	for _, v := range got {
		all = all.join(v)
	}
	maps.DeleteFunc(all.Chats, func(_ string, c chat) bool { return c.over() })
	news := !alike(mine, all)
	if news {
		if e := db.takeTalks(sha, mine, all); e != nil {
			db.talks.Unlock()
			return e
		}
		stamp = talksStamp(dir)
	}
	sent = sent || stamp == "" || slices.ContainsFunc(got, func(v talks) bool { return alike(v.join(talks{}), all) })
	know := func(read []string, sent string) error {
		k.Read, k.Sent, k.Reset = read, sent, knownTalks(dir).Reset
		return saveConfig(filepath.Join(dir, talksKnownFile), k)
	}
	before := k.Sent
	if sent {
		before = stamp
	}
	e := know(read, before)
	db.talks.Unlock()
	if news {
		db.Lock()
		if db.sync.talked == nil {
			db.sync.talked = map[string]int{}
		}
		db.sync.talked[sha]++
		db.Unlock()
		db.changed()
	}
	if e != nil || sent {
		return errors.Join(e, trouble)
	}

	name := item + "-" + id()
	b := s.Key.seal(name, all.pack())
	ctx, cancel := context.WithTimeout(ctx, transferTime(int64(len(b))))
	defer cancel()
	e = at.putFile(ctx, s.Vault, name, int64(len(b)), bytes.NewReader(b))
	if e == nil {
		db.talks.Lock()
		e = know([]string{name}, stamp)
		db.talks.Unlock()
	}
	db.Lock()
	if e != nil {
		db.sync.talksDue = true
	} else if db.still(s.Key) && db.sync.talks != nil {
		db.sync.talks = maps.Clone(db.sync.talks)
		db.sync.talks[name] = true
	}
	db.Unlock()
	if e != nil {
		return e
	}
	// Those that cannot be deleted now are read once more and go the next time.
	_ = at.dropTalks(ctx, s, read)
	return trouble
}

func getTalks(ctx context.Context, at journalPlace, s JournalSync, name string) (talks, error) {
	ctx, cancel := context.WithTimeout(ctx, transferTime(1<<20))
	defer cancel()
	r, e := at.getFile(ctx, s.Vault, name)
	if e != nil {
		return talks{}, e
	}
	defer r.Close()
	b, e := io.ReadAll(r)
	if e != nil {
		return talks{}, errors.New("논문의 대화를 끝까지 받지 못했습니다")
	}
	if b, e = s.Key.open(name, b); e != nil {
		return talks{}, e
	}
	return unpackTalks(b)
}
