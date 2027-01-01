package main

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"
)

var firstProjects = []Project{{"study", "기초 공부", "#4782ea", ""}, {"reading", "논문 읽기", "#9166d8", ""}, {"experiment", "실험", "#e89a43", ""}, {"meeting", "랩 미팅", "#17a48a", ""}}

const maxFile = 2 << 30
const maxState = 128 << 20
const maxBackup int64 = 1 << 40

type Project struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Color  string `json:"color"`
	Parent string `json:"parent,omitempty"`
}

// isGroup says that no day can have the project: it only holds others.
func isGroup(p Project) bool { return strings.HasPrefix(p.ID, "group-") }

type Task struct {
	Text string `json:"text"`
	Done bool   `json:"done"`
}
type File struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	Size int64  `json:"size"`
	SHA  string `json:"sha256"`
}
type Lecture struct {
	Title    string `json:"title"`
	URL      string `json:"url"`
	Progress string `json:"progress"`
}
type Entry struct {
	Lectures []Lecture `json:"lectures,omitempty"`
	Work     string    `json:"work"`
	Learn    string    `json:"learn"`
	Parts    []Part    `json:"parts,omitempty"`
	Tasks    []Task    `json:"tasks"`
	Projects []string  `json:"projects"`
	Files    []File    `json:"files"`
	Updated  string    `json:"updated"`
}
type State struct {
	Goals    []Goal           `json:"goals,omitempty"`
	Version  int              `json:"version"`
	Rev      string           `json:"rev"`
	Projects []Project        `json:"projects"`
	Sections []Section        `json:"sections,omitempty"`
	Entries  map[string]Entry `json:"entries"`
	Accepted []string         `json:"accepted"`
}
type Prefs struct {
	MeetingDay    *int              `json:"meetingDay,omitempty"`
	GoalsFolded   bool              `json:"goalsFolded,omitempty"`
	Backup        string            `json:"backup"`
	Last          string            `json:"last"`
	Server        string            `json:"server"`
	Remote        string            `json:"remote"`
	Repo          string            `json:"repo"`
	Local         string            `json:"local"`
	Notion        string            `json:"notion"`
	ResearchNotes map[string]string `json:"researchNotes,omitempty"`
	// Folders are the research folders. Repo and Local are only read from settings of earlier versions.
	Folders []Folder `json:"folders"`
	// Off means the app never asks GitHub for a newer release by itself.
	NoUpdateCheck bool `json:"noUpdateCheck"`
	// Zoom is the size of the page in the app's window. Zero means it was never changed.
	Zoom float64 `json:"zoom,omitempty"`
	// PDFPages is the page at which each PDF was left, by the start of its sha256.
	PDFPages map[string]int `json:"pdfPages,omitempty"`
	// Folded holds the projects whose lower ones are out of sight. Sizes are the widths of the columns that were dragged.
	Folded map[string]bool `json:"folded,omitempty"`
	Sizes  map[string]int  `json:"sizes,omitempty"`
	// Outlines is the table of contents that was open last, by project.
	Outlines map[string]string `json:"outlines,omitempty"`
	// OutlineInline opens project outlines in the current window; the default is a separate window.
	OutlineInline bool `json:"outlineInline,omitempty"`
	// DayFiles keeps the row of a day's files unfolded.
	DayFiles bool `json:"dayFiles,omitempty"`
	// QuoteTo is the item that takes quotes from papers, or empty for the one written in last.
	QuoteTo string `json:"quoteTo,omitempty"`
	// PaperTab is what stands beside a paper: its notes, the questions about it (ask), its translation, or the day when
	// empty.
	PaperTab string `json:"paperTab,omitempty"`
	// The passage over the questions about a paper is shown as it is, in Korean (ko) or both, or folded to a line.
	PinShow   string `json:"pinShow,omitempty"`
	PinFolded bool   `json:"pinFolded,omitempty"`
	// AI is how the tools are asked questions (ask) and for translations (translate).
	AI struct {
		Ask       Asking `json:"ask"`
		Translate Asking `json:"translate"`
	} `json:"ai"`
	// AskTool is only read from settings of earlier versions.
	AskTool string `json:"askTool,omitempty"`
	// PaperFit is how a paper is sized when it opens: text, page-width or page-fit. Empty means the width.
	PaperFit string `json:"paperFit,omitempty"`
	// The paper has the whole window, without the day or the notes beside it.
	PaperWide bool `json:"paperWide,omitempty"`
	// Keys holds the shortcuts that were changed, by action. An empty one means the action has none. The page knows the
	// actions and their usual keys.
	Keys map[string]string `json:"keys,omitempty"`
}

// Asking is a tool, the model chosen for each tool, how long it thinks (models and efforts in assistant.go), and
// whether Codex is asked with Daybreak (codex.go).
type Asking struct {
	Tool     string            `json:"tool,omitempty"`
	Models   map[string]string `json:"models,omitempty"`
	Effort   string            `json:"effort,omitempty"`
	Daybreak bool              `json:"daybreak,omitempty"`
}
type Store struct {
	sync.Mutex
	root         string
	stale        []string // unlinked originals Windows could not delete while they were being read
	s            State
	p            Prefs
	token        string
	changed      func() // tells open windows that the journal or the received drafts changed
	slackMu      sync.Mutex
	slackToken   string
	slack        SlackConfig
	sharing      RoomBook
	member       atomic.Value // sharing.Client.Token, readable under the journal lock
	hubServer    *http.Server
	relayServer  *http.Server
	relayTouched time.Time
	extMu        sync.RWMutex
	hubData      *Hub
	shareMu      sync.Mutex
	held         *os.File // the lock of the folder the journal just moved to
	journal      JournalSync
	sync         syncing
	talks        sync.Mutex // the files of conversations; taken last
	mirror       NotionSync
	noting       noting
	accounts
}
type Obj = map[string]any

func id() string {
	var b [16]byte
	if _, e := rand.Read(b[:]); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b[:])
}
func validDate(s string) bool {
	d, e := time.Parse("2006-01-02", s)
	return e == nil && d.Year() >= 1000 && d.Year() <= 9999
}

var ident = regexp.MustCompile(`^[0-9a-zA-Z_-]{1,64}$`)
var hashRE = regexp.MustCompile(`^[a-f0-9]{64}$`)
var rgb = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
var badname = regexp.MustCompile(`[\x00-\x1f<>:"/\\|?*]`)
var reserved = regexp.MustCompile(`(?i)^(PRN|AUX|CON|NUL|COM[0-9]|LPT[0-9])($|\.)`)

func safeName(n string) string {
	n = strings.Trim(badname.ReplaceAllString(n, "_"), ". ")
	if n == "" {
		n = "attachment"
	}
	if reserved.MatchString(n) {
		n = "_" + n
	}
	if len(n) > 180 {
		ext := filepath.Ext(n)
		if len(ext) > 20 {
			ext = ""
		}
		for len(n) > 158 {
			_, a := utf8.DecodeLastRuneInString(n)
			n = n[:len(n)-a]
		}
		n += ext
	}
	return n
}
func validKind(k string) bool { return k == "paper" || k == "note" || k == "result" || k == "other" }

const badTitle = "제목은 한 줄, 40자까지 쓸 수 있습니다"

func validTitle(s string) bool {
	return utf8.RuneCountInString(s) <= 40 && !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' })
}
func (s State) validate() error {
	if e := validGoals(s.Goals); e != nil {
		return e
	}
	if (s.Version != 1 && s.Version != 2) || s.Entries == nil || s.Projects == nil || !ident.MatchString(s.Rev) {
		return errors.New("지원하지 않는 일지 형식입니다")
	}
	ids := map[string]bool{}
	files := map[string]bool{}
	sizes := map[string]int64{}
	for _, p := range s.Projects {
		if !ident.MatchString(p.ID) || ids[p.ID] || strings.TrimSpace(p.Name) == "" || len(p.Name) > 160 || !rgb.MatchString(p.Color) {
			return errors.New("프로젝트 이름이나 색상을 확인하세요")
		}
		ids[p.ID] = true
	}
	if e := validSections(s.Sections); e != nil {
		return e
	}
	for d, v := range s.Entries {
		if !validDate(d) {
			return errors.New("잘못된 날짜입니다")
		}
		for i, x := range v.Parts {
			if !ident.MatchString(x.ID) || partIn(v.Parts, x.ID) != i || !validTitle(x.Title) {
				return errors.New(badTitle)
			}
		}
		for _, p := range v.Projects {
			if !ids[p] {
				return errors.New("등록되지 않은 프로젝트입니다")
			}
		}
		for _, l := range v.Lectures {
			if !validLecture(l) {
				return errors.New("강의 제목과 웹 주소를 확인하세요")
			}
		}
		for _, f := range v.Files {
			if size, ok := sizes[f.SHA]; ok && size != f.Size {
				return errors.New("파일 크기 정보가 일치하지 않습니다")
			}
			sizes[f.SHA] = f.Size
			if !ident.MatchString(f.ID) || files[f.ID] || f.Name != safeName(f.Name) || !validKind(f.Kind) || f.Size < 0 || f.Size > maxFile || !hashRE.MatchString(f.SHA) {
				return errors.New("첨부파일 정보가 손상되었습니다")
			}
			files[f.ID] = true
		}
	}
	for _, a := range s.Accepted {
		if !ident.MatchString(a) {
			return errors.New("잘못된 제안 ID")
		}
	}
	return nil
}
func atom(path string, b []byte) error {
	dir := filepath.Dir(path)
	if e := os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(dir, ".tmp-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = f.Write(b)
	if e == nil {
		e = f.Sync()
	}
	ec := f.Close()
	if e != nil {
		return e
	}
	if ec != nil {
		return ec
	}
	return os.Rename(f.Name(), path)
}
func (db *Store) path(s ...string) string { return filepath.Join(db.root, filepath.Join(s...)) }
func openStore(root string) (*Store, error) {
	db := &Store{root: root, token: os.Getenv("NOTION_TOKEN"), changed: func() {}}
	b, e := os.ReadFile(db.path("journal.json"))
	if errors.Is(e, os.ErrNotExist) {
		// Fresh installs start with personal outbound integrations disabled.
		if _, e = db.setPersonalLock(true); e != nil {
			return nil, e
		}
		s := State{Version: 2, Rev: id(), Projects: slices.Clone(firstProjects), Entries: map[string]Entry{}, Accepted: []string{}}
		e = db.commit(s)
	} else if e == nil {
		e = json.Unmarshal(b, &db.s)
		if e == nil {
			db.s.Projects = fixParents(db.s.Projects)
			e = db.s.validate()
		}
	}
	if e != nil {
		return nil, e
	}
	b, e = os.ReadFile(db.path("settings.json"))
	if e == nil {
		if e = json.Unmarshal(b, &db.p); e != nil {
			return nil, e
		}
	} else if !errors.Is(e, os.ErrNotExist) {
		return nil, e
	}
	if db.p.Folders == nil {
		db.p.Folders = oldFolders(db.p)
	}
	if db.p.Backup == "" {
		home, _ := os.UserHomeDir()
		db.p.Backup = filepath.Join(home, "Dayfolio Backups")
	}
	if e = db.loadIntegrations(); e != nil {
		return nil, e
	}
	if db.s.Version == 1 {
		if e = db.upgrade(); e != nil {
			return nil, e
		}
	}
	return db, nil
}

// A shortcut as the page writes it: the modifiers, then one sign or an arrow.
var keyPattern = regexp.MustCompile(`^((mod )?(alt )?(shift )?([^ ]|Arrow(Left|Right|Up|Down)))?$`)

func validKeys(keys map[string]string) error {
	if len(keys) > 100 {
		return errors.New("단축키를 확인해 주세요")
	}
	for _, k := range keys {
		if !keyPattern.MatchString(k) {
			return errors.New("단축키를 확인해 주세요")
		}
	}
	return nil
}
func (db *Store) preferences(p Prefs) error {
	if p.MeetingDay != nil && (*p.MeetingDay < -1 || *p.MeetingDay > 6) {
		return errors.New("랩미팅 요일을 확인해 주세요")
	}
	b, e := json.MarshalIndent(p, "", "  ")
	if e != nil {
		return e
	}
	if e = atom(db.path("settings.json"), b); e != nil {
		return e
	}
	db.p = p
	// Writing on into the page chosen before would surprise.
	if db.mirror.On && pageID(p.Notion) != db.mirror.Page {
		e = db.notionOff()
		db.noting.note = "고른 페이지를 바꿔 일지 동기화를 껐습니다. 새 페이지와 동기화하려면 다시 켜세요."
	}
	return e
}
func (db *Store) commit(s State) error {
	s.keepSections(db.s.Sections)
	s.Rev = id()
	if err := s.validate(); err != nil {
		return err
	}
	b, e := json.MarshalIndent(s, "", "  ")
	if e != nil {
		return e
	}
	if len(b) > maxState {
		return errors.New("일지 텍스트 용량 한도를 초과했습니다")
	}
	if db.s.Rev != "" {
		snap := db.path("history", time.Now().Format("2006-01-02")+".json")
		if _, e := os.Stat(snap); os.IsNotExist(e) {
			old, _ := json.Marshal(db.s)
			if e := atom(snap, old); e != nil {
				return e
			}
		}
	}
	if e := atom(db.path("journal.json"), b); e != nil {
		return e
	}
	old := db.s
	db.s = s
	if old.Version == 2 {
		db.sweep(old)
	}
	db.syncSoon(syncDelay)
	db.notionSoon()
	db.changed()
	return nil
}
func (db *Store) clone() State {
	n := db.s
	n.Entries = make(map[string]Entry, len(db.s.Entries))
	for k, v := range db.s.Entries {
		n.Entries[k] = v
	}
	n.Accepted = slices.Clone(n.Accepted)
	return n
}
func (db *Store) file(d string, f File) string { return db.path("objects", f.SHA) }
func (db *Store) find(d, x string) (File, bool) {
	for _, f := range db.s.Entries[d].Files {
		if f.ID == x {
			return f, true
		}
	}
	return File{}, false
}

// set writes a day into n as the window sent it. Only files that the day has can stay in it.
func (db *Store) set(n *State, d string, v Entry) error {
	for _, f := range v.Files {
		prior, ok := db.find(d, f.ID)
		prior.Kind = f.Kind
		if !ok || prior != f {
			return errors.New("파일 정보가 변경되었습니다. 다시 열어주세요")
		}
	}
	v.Updated = time.Now().Format(time.RFC3339)
	v.Parts = slices.Clone(v.Parts)
	for i := range v.Parts {
		v.Parts[i].Title = strings.TrimSpace(v.Parts[i].Title)
	}
	n.put(d, v)
	return nil
}
func (db *Store) entry(d string, v Entry, accepted string) error {
	if !validDate(d) {
		return errors.New("일지 날짜를 확인하세요")
	}
	n := db.clone()
	if e := db.set(&n, d, v); e != nil {
		return e
	}
	if accepted != "" && !slices.Contains(n.Accepted, accepted) {
		n.Accepted = append(n.Accepted, accepted)
	}
	if e := db.commit(n); e != nil {
		return e
	}
	if accepted != "" {
		_ = os.Remove(db.path("inbox", accepted+".json"))
	}
	return nil
}

// rebase carries an edit over to a day that changed elsewhere since the edit began. The caller holds the lock.
func (db *Store) rebase(d string, base, mine Entry) Entry {
	now := db.s.Entries[d]
	v := mergeEntry(base, mine, now)
	v.Files = slices.DeleteFunc(v.Files, func(f File) bool { return !slices.ContainsFunc(now.Files, func(x File) bool { return x.ID == f.ID }) })
	v.Projects = slices.DeleteFunc(v.Projects, func(x string) bool {
		return !slices.ContainsFunc(db.s.Projects, func(p Project) bool { return p.ID == x })
	})
	return v
}

// projects stores the list of projects, and in the same step what is left of the days deleted with one.
func (db *Store) projects(ps []Project, days map[string]Entry) error {
	n := db.clone()
	for d, v := range days {
		if e := db.set(&n, d, v); e != nil {
			return e
		}
	}
	n.Projects = ps
	n.dropUnknownProjects()
	return db.commit(n)
}

// sections stores the list of items that all days follow.
func (db *Store) sections(list []Section) error {
	n := db.clone()
	n.Sections = storedSections(list)
	return db.commit(n)
}
func writeBlob(path string, src io.Reader, limit int64) (int64, string, error) {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return 0, "", e
	}
	out, e := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return 0, "", e
	}
	h := sha256.New()
	sz, e := io.Copy(io.MultiWriter(out, h), io.LimitReader(src, limit+1))
	if e == nil && sz > limit {
		e = errors.New("파일 용량 제한을 초과했습니다")
	}
	if e == nil {
		e = out.Sync()
	}
	ec := out.Close()
	if e == nil {
		e = ec
	}
	if e != nil {
		os.Remove(path)
	}
	return sz, hex.EncodeToString(h.Sum(nil)), e
}
func noteMD(d string, v Entry, s State, paths map[string]string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# %s 연구일지\n\n", d)
	for _, p := range s.Projects {
		if slices.Contains(v.Projects, p.ID) {
			b.WriteString(p.Name + "  ")
		}
	}
	b.WriteString("\n")
	// Work, learn and the tasks are written even when empty; further texts only with something in them.
	texts := map[string]string{"work": v.Work, "learn": v.Learn}
	for _, x := range v.Parts {
		if x.Text != "" {
			texts[x.ID] = x.Text
		}
	}
	for _, x := range s.layout(v) {
		if text, ok := texts[x.ID]; ok && x.ID != "tasks" {
			fmt.Fprintf(&b, "\n## %s\n\n%s\n", x.Title, text)
		}
	}
	fmt.Fprintf(&b, "\n## %s\n\n", s.title(v, "tasks"))
	for _, t := range v.Tasks {
		x := " "
		if t.Done {
			x = "x"
		}
		fmt.Fprintf(&b, "- [%s] %s\n", x, t.Text)
	}
	if len(v.Lectures) > 0 {
		fmt.Fprintf(&b, "\n## %s\n\n", s.title(v, "lectures"))
		for _, l := range v.Lectures {
			fmt.Fprintf(&b, "- [%s](<%s>) %s\n", l.Title, l.URL, l.Progress)
		}
	}
	if len(v.Files) > 0 {
		fmt.Fprintf(&b, "\n## %s\n\n", s.title(v, "files"))
		for _, f := range v.Files {
			fmt.Fprintf(&b, "- [%s](<../../%s>)\n", f.Name, mdPath(paths[f.SHA]))
		}
	}
	if notes := v.notes(); len(notes) > 0 {
		b.WriteString("\n## 논문 주석\n")
		for _, x := range notes {
			fmt.Fprintf(&b, "\n### %s\n\n%s\n", x.Title, x.Text)
		}
	}
	for _, x := range v.outlines() {
		b.WriteString("\n## " + cmp.Or(x.Title, "목차표"))
		if name := s.outlined(x); name != "" {
			b.WriteString(" · " + name)
		}
		fmt.Fprintf(&b, "\n\n%s\n", outlineMarkdown(x.Text))
	}
	return b.String()
}
