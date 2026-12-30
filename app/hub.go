package main

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Hub has no Store reference. Its entire data set lives under a separate root.
const shareFileLimit = 128 << 20
const postLimit = 256 << 20
const maxHubJSON = 32 << 20

// Members' content stops here, so signing in and administration still fit when the server is full.
const contentLimit = maxHubJSON * 3 / 4
const memberLimit = 4 << 20

type Member struct {
	ID    string   `json:"id"`
	Nick  string   `json:"nick"`
	Admin bool     `json:"admin"`
	Days  []string `json:"days,omitempty"`
	// When an account asked to join. Until an administrator approves it, it is no member.
	Waiting int64 `json:"waiting,omitempty"`
	Inviter bool  `json:"inviter,omitempty"` // may invite new users, as administrators may
}
type Relationship struct{ From, To string }
type SharedPost struct {
	ID       string    `json:"id"`
	Author   string    `json:"author"`
	Date     string    `json:"date"`
	Text     string    `json:"text"`
	Ask      string    `json:"ask"`
	Next     string    `json:"next"`
	Created  string    `json:"created"`
	Files    []File    `json:"files,omitempty"`
	Lectures []Lecture `json:"lectures,omitempty"`
	Parent   string    `json:"parent,omitempty"` // a reply: the post it answers, which is no reply itself
}
type Room struct {
	ID     string       `json:"id"`
	Name   string       `json:"name"`
	Mode   string       `json:"mode"`
	Goal   string       `json:"goal"`
	Owner  string       `json:"owner"`
	People []string     `json:"people"`
	Posts  []SharedPost `json:"posts"`
}
type Invitation struct {
	Until          int64
	Room, User, By string
}
type HubData struct {
	People    map[string]Member
	Tokens    map[string]string
	Passwords map[string]Password
	Codes     map[string]Invitation
	Edges     []Relationship
	Rooms     map[string]Room
	Open      bool // Anyone who reaches the server may ask to sign up without an invitation.
	Name      string
	Host      string // the account of the server computer, found again at every start
}
type Hub struct {
	sync.Mutex
	root  string
	host  string // digest of the server computer's token, which must keep working
	db    HubData
	slots chan struct{}
	relay RelayConfig
	tries map[string]attempts
	// Members' journals. A lock and slots of their own keep long transfers away from everything else.
	vaults              sync.Mutex
	journals, transfers chan struct{}
}
type HubRequest struct {
	Op, Nick, Room, Peer, Post, Mode, Name, Goal, Invite, Secret string
	Parent                                                       string
	Proof, Vault, Push                                           string
	Key                                                          WrappedKey
	Since                                                        int64
	Replies                                                      int  // to a post that is removed, as the app showed them
	Waits                                                        bool // the app knows that a sign-up waits for approval
	Items                                                        []VaultRef
	hashed                                                       Password
	Date, Text, Ask, Next                                        string
	Days                                                         []string
	Lectures                                                     []Lecture
	Files                                                        []File
}

func digest(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
func okWord(s string, n int) bool {
	return strings.TrimSpace(s) != "" && len(s) <= n && !ctrl.MatchString(s)
}
func sameName(a, b string) bool { return strings.EqualFold(a, strings.TrimSpace(b)) }
func uniqueName(d HubData, n string) bool {
	if !okWord(n, 72) {
		return false
	}
	for _, p := range d.People {
		if sameName(p.Nick, n) {
			return false
		}
	}
	return true
}
func (h *Hub) persist(d HubData, limit int) error {
	b, e := json.Marshal(d)
	if e != nil || len(b) > limit {
		return errors.New("서버 기록 용량을 확인해 주세요")
	}
	if atom(filepath.Join(h.root, "hub.json"), b) != nil {
		return errors.New("서버 디스크에 저장할 수 없습니다")
	}
	h.db = d
	return nil
}
func openHub(root, nick, token string) (*Hub, error) {
	h := &Hub{root: root, slots: make(chan struct{}, 4), journals: make(chan struct{}, 8), transfers: make(chan struct{}, 4), tries: map[string]attempts{}}
	if e := readConfig(filepath.Join(root, "hub.json"), &h.db); e != nil {
		return nil, e
	}
	if h.db.People == nil {
		if !okWord(nick, 72) || !hashRE.MatchString(token) {
			return nil, errors.New("서버 관리자 이름을 입력하세요")
		}
		me := id()
		if e := h.persist(HubData{People: map[string]Member{me: {ID: me, Nick: nick, Admin: true}}, Tokens: map[string]string{digest(token): me}, Codes: map[string]Invitation{}, Rooms: map[string]Room{}}, maxHubJSON); e != nil {
			return nil, e
		}
	}
	if h.db.Codes == nil || h.db.Rooms == nil || h.db.Tokens[digest(token)] == "" {
		return nil, errors.New("서버 데이터와 관리자 설정이 일치하지 않습니다")
	}
	h.host = digest(token)
	h.db.Host = h.db.Tokens[h.host]
	return h, nil
}
func (d HubData) follows(a, b string) bool { return slices.Contains(d.Edges, Relationship{a, b}) }
func (d HubData) friends(a, b string) bool { return d.follows(a, b) && d.follows(b, a) }

const requestAge = 30 * 24 * 3600
const requestLimit = 50

const nameLimit = 40

func validName(n string) bool { return utf8.RuneCountInString(n) <= nameLimit && !ctrl.MatchString(n) }

// dropCodes removes the codes that someone made for others and may no longer make.
func (d *HubData) dropCodes(who string) {
	p := d.People[who]
	for k, c := range d.Codes {
		if c.By == who && c.User != who && !p.Admin && (c.User != "" || !p.Inviter) {
			delete(d.Codes, k)
		}
	}
}

var errInviter = errors.New("새 사용자 초대 권한이 없습니다. 서버 관리자에게 요청하세요")
var errWaiting = errors.New("관리자가 가입을 승인하면 쓸 수 있습니다")
var errAsked = errors.New("가입을 신청했습니다. 서버 관리자가 승인하면 같은 닉네임과 비밀번호로 ‘로그인’하세요")
var errFull = errors.New("가입 신청이 너무 많이 쌓였습니다. 서버 관리자에게 알려 주세요")

func expired(p Member, now int64) bool { return p.Waiting != 0 && p.Waiting < now-requestAge }
func (d HubData) full() bool {
	n := 0
	for _, p := range d.People {
		if p.Waiting != 0 {
			n++
		}
	}
	return n >= requestLimit
}

// expire runs before every request, so an old request is nowhere to be seen. The next save keeps it so.
func (d *HubData) expire() {
	now := time.Now().Unix()
	for k, p := range d.People {
		if expired(p, now) {
			d.forget(k)
		}
	}
}

// forget deletes an account and every way of signing in to it.
func (d *HubData) forget(who string) {
	for k, v := range d.Tokens {
		if v == who {
			delete(d.Tokens, k)
		}
	}
	delete(d.People, who)
	delete(d.Passwords, who)
}

// weight is how much of the shared index a member's posts, spaces and dates take.
func (d HubData) weight(me string) int {
	n := 11 * len(d.People[me].Days)
	for _, r := range d.Rooms {
		for _, p := range r.Posts {
			if p.Author == me {
				b, _ := json.Marshal(p)
				n += len(b)
			}
		}
		if r.Owner == me {
			r.Posts = nil
			b, _ := json.Marshal(r)
			n += len(b)
		}
	}
	return n
}

// growing lists the operations that add members' content, as opposed to signing in and administration.
func growing(op string) bool {
	return slices.Contains([]string{"publish", "create", "add", "days", "friend"}, op)
}
func (d HubData) visible(me string) Obj {
	if d.People[me].Waiting != 0 {
		return Obj{"me": me, "waiting": true, "nick": d.People[me].Nick}
	}
	requests := []Member{}
	people := map[string]Member{}
	edges := []Relationship{}
	rooms := map[string]Room{}
	for k, p := range d.People {
		if p.Waiting != 0 {
			if d.People[me].Admin {
				requests = append(requests, p)
			}
			continue
		}
		if k != me && !d.friends(me, k) {
			p.Days = nil
		}
		people[k] = p
	}
	for _, e := range d.Edges {
		if e.From == me || e.To == me {
			edges = append(edges, e)
		}
	}
	for k, r := range d.Rooms {
		if slices.Contains(r.People, me) {
			rooms[k] = r
		}
	}
	// A fixed order, or every refresh would look like a change.
	slices.SortFunc(requests, func(a, b Member) int { return cmp.Or(cmp.Compare(a.Waiting, b.Waiting), cmp.Compare(a.ID, b.ID)) })
	out := Obj{"me": me, "people": people, "edges": edges, "rooms": rooms, "name": d.Name, "password": d.Passwords[me].Journal.ID != "", "open": d.Open,
		"threads": true} // without it the app offers no replies, which an older server would take as posts
	if d.People[me].Admin {
		devices, codes, now := map[string]int{}, 0, time.Now().Unix()
		for _, who := range d.Tokens {
			devices[who]++
		}
		for _, c := range d.Codes {
			if c.Until >= now {
				codes++
			}
		}
		out["requests"], out["devices"], out["codes"], out["host"] = requests, devices, codes, d.Host
	}
	return out
}

// sizes tells an administrator how much room each member's encrypted journal takes.
func (h *Hub) sizes(out Obj, d HubData, me string) Obj {
	if !d.People[me].Admin {
		return out
	}
	sizes := map[string]int64{}
	for k := range d.People {
		_ = filepath.WalkDir(h.vaultDir(k), func(_ string, f os.DirEntry, e error) error {
			if e == nil && !f.IsDir() {
				if i, e := f.Info(); e == nil {
					sizes[k] += i.Size()
				}
			}
			return nil
		})
	}
	out["journals"] = sizes
	return out
}

var errClosed = errors.New("지금은 새로 가입할 수 없습니다. 서버 관리자에게 초대 코드를 요청하세요")
var errName = errors.New("이미 쓰고 있거나 쓸 수 없는 닉네임입니다. 한글 기준 24자까지 가능합니다")
var errAccess = errors.New("접근할 수 없습니다. 초대와 멤버 권한을 확인하세요")

func (d *HubData) change(me string, q HubRequest) (Obj, error) {
	p := d.People[me]
	r, hasRoom := d.Rooms[q.Room]
	member := hasRoom && slices.Contains(r.People, me)
	owner := member && r.Owner == me
	other, hasPeer := d.People[q.Peer]
	peer := hasPeer && other.Waiting == 0 && q.Peer != me
	now := time.Now().Unix()
	before := 0
	if growing(q.Op) && !p.Admin {
		before = d.weight(me)
	}
	if d.Passwords == nil {
		d.Passwords = map[string]Password{}
	}
	for x, c := range d.Codes {
		if c.Until < now {
			delete(d.Codes, x)
		}
	}
	switch q.Op {
	case "join":
		c, ok := d.Codes[digest(q.Invite)]
		if !ok || !hashRE.MatchString(q.Secret) || d.Tokens[digest(q.Secret)] != "" {
			return nil, errors.New("사용했거나 만료된 초대입니다. 새 코드를 요청하세요")
		}
		me = c.User
		if me == "" {
			n := strings.TrimSpace(q.Nick)
			if n == "" {
				n = "멤버-" + id()[:6]
			}
			if !uniqueName(*d, n) {
				return nil, errors.New("다른 닉네임을 입력하세요. 한글 기준 24자까지 가능합니다")
			}
			me = id()
			d.People[me] = Member{ID: me, Nick: n}
		} else if d.People[me].ID == "" {
			return nil, errAccess
		}
		if c.Room != "" {
			x, ok := d.Rooms[c.Room]
			if !ok {
				return nil, errAccess
			}
			if !slices.Contains(x.People, me) {
				x.People = append(x.People, me)
				d.Rooms[c.Room] = x
			}
		}
		d.Tokens[digest(q.Secret)] = me
		delete(d.Codes, digest(q.Invite))
	case "signup", "login":
		if !hashRE.MatchString(q.Secret) || d.Tokens[digest(q.Secret)] != "" {
			return nil, errAccess
		}
		if q.Op == "signup" {
			n := strings.TrimSpace(q.Nick)
			if !d.Open {
				return nil, errClosed
			}
			if !uniqueName(*d, n) {
				return nil, errName
			}
			if d.full() {
				return nil, errFull
			}
			me = id()
			d.People[me] = Member{ID: me, Nick: n, Waiting: now}
			d.Passwords[me] = q.hashed
		} else if d.People[me].ID == "" {
			return nil, errAccess
		} else if d.People[me].Waiting != 0 && !q.Waits {
			return nil, errWaiting
		}
		// An older app gets no token for a waiting account: it would take it for a member.
		if d.People[me].Waiting == 0 || q.Waits {
			d.Tokens[digest(q.Secret)] = me
		}
	case "password":
		// Another window may have signed in to a different account since the dialog opened.
		if q.Peer != me {
			return nil, errors.New("로그인한 계정이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요")
		}
		d.Passwords[me] = q.hashed
	case "signups":
		if !p.Admin {
			return nil, errAccess
		}
		d.Open = q.Mode == "on"
	case "approve", "refuse":
		if !p.Admin {
			return nil, errAccess
		}
		if other.Waiting == 0 {
			return nil, errors.New("이미 처리했거나 취소한 가입 신청입니다. 새로고침하세요")
		}
		if q.Op == "approve" {
			other.Waiting = 0
			d.People[q.Peer] = other
		} else {
			d.forget(q.Peer)
		}
	case "access":
		// The answer carries no secret. The app makes the code from the address and certificate.
		if !p.Admin {
			return nil, errAccess
		}
		return Obj{"name": d.Name}, nil
	case "rename":
		if !p.Admin {
			return nil, errAccess
		}
		n := strings.TrimSpace(q.Name)
		if !validName(n) {
			return nil, errors.New("서버 이름은 40자까지 한 줄로 적으세요")
		}
		d.Name = n
	case "admin", "inviter":
		if !p.Admin || other.Waiting != 0 || other.ID == "" {
			return nil, errAccess
		}
		on := q.Mode == "on"
		// The server computer stays an administrator, so one always remains.
		if q.Op == "admin" && q.Peer == d.Host && !on {
			return nil, errors.New("서버 컴퓨터의 계정은 관리자에서 해제할 수 없습니다")
		}
		if q.Op == "admin" {
			other.Admin = on
		} else {
			other.Inviter = on
		}
		d.People[q.Peer] = other
		d.dropCodes(q.Peer)
	case "nickname":
		n := strings.TrimSpace(q.Nick)
		if n != p.Nick && !uniqueName(*d, n) {
			return nil, errors.New("다른 닉네임을 입력하세요")
		}
		p.Nick = n
		d.People[me] = p
	case "invite", "pair", "recover":
		if len(d.Codes) >= 2000 {
			return nil, errors.New("사용하지 않은 초대를 먼저 만료하세요")
		}
		issued := 0
		for _, c := range d.Codes {
			if c.By == me {
				issued++
			}
		}
		if issued >= 50 && !p.Admin {
			return nil, errors.New("사용하지 않은 코드가 너무 많습니다. 내일 다시 시도하거나 서버 관리자에게 문의하세요")
		}
		code := id() + id()
		c := Invitation{Until: now + 86400, Room: q.Room, By: me}
		if q.Op == "pair" {
			c = Invitation{Until: now + 600, User: me, By: me}
		} else if q.Op == "recover" {
			// A separate operation: older servers ignore Peer in pair and would hand out the administrator's own account.
			if !p.Admin || !peer {
				return nil, errAccess
			}
			if q.Peer == d.Host {
				return nil, errors.New("서버 컴퓨터의 계정은 그 컴퓨터에서만 비밀번호를 바꿀 수 있습니다")
			}
			c = Invitation{Until: now + 600, User: q.Peer, By: me}
		} else if q.Op == "invite" && !p.Admin && !p.Inviter {
			return nil, errInviter
		} else if q.Room != "" && !owner {
			return nil, errAccess
		}
		d.Codes[digest(code)] = c
		return Obj{"invite": code}, nil
	case "cancel-invites":
		if !p.Admin {
			return nil, errAccess
		}
		clear(d.Codes)
	case "friend":
		if !peer {
			return nil, errAccess
		}
		if !d.follows(me, q.Peer) {
			d.Edges = append(d.Edges, Relationship{me, q.Peer})
		}
	case "unfriend":
		if !peer {
			return nil, errAccess
		}
		d.Edges = slices.DeleteFunc(d.Edges, func(e Relationship) bool { return e == (Relationship{me, q.Peer}) || e == (Relationship{q.Peer, me}) })
	case "days":
		if len(q.Days) > 10000 {
			return nil, errors.New("공개할 날짜를 줄여 주세요")
		}
		for _, v := range q.Days {
			if !validDate(v) {
				return nil, errors.New("날짜를 확인하세요")
			}
		}
		slices.Sort(q.Days)
		p.Days = slices.Compact(q.Days)
		d.People[me] = p
	case "create":
		n := strings.TrimSpace(q.Name)
		if !okWord(n, 150) || len(q.Goal) > 1500 || (q.Mode != "project" && q.Mode != "study") {
			return nil, errors.New("공간 이름과 목표를 확인하세요")
		}
		r = Room{ID: id(), Name: n, Mode: q.Mode, Goal: q.Goal, Owner: me, People: []string{me}, Posts: []SharedPost{}}
		if q.Peer != "" {
			if !peer || !d.friends(me, q.Peer) {
				return nil, errAccess
			}
			r.People = append(r.People, q.Peer)
		}
		d.Rooms[r.ID] = r
	case "add", "kick", "leave":
		who := q.Peer
		if q.Op == "leave" {
			if !member || owner {
				return nil, errors.New("공간 소유자는 나갈 수 없습니다")
			}
			who = me
		} else if !owner || !peer {
			return nil, errAccess
		}
		if q.Op == "add" {
			if !d.friends(me, who) {
				return nil, errors.New("먼저 친구 요청을 수락해 주세요")
			}
			if !slices.Contains(r.People, who) {
				r.People = append(r.People, who)
			}
		} else {
			r.People = slices.DeleteFunc(r.People, func(k string) bool { return k == who })
		}
		d.Rooms[r.ID] = r
	case "publish":
		if !member {
			return nil, errAccess
		}
		if !validDate(q.Date) || len(q.Text)+len(q.Ask)+len(q.Next) > 65536 || len(q.Lectures) > 50 || len(q.Files) > 20 {
			return nil, errors.New("날짜와 본문 길이, 첨부 수를 확인하세요")
		}
		for _, l := range q.Lectures {
			if !validLecture(l) {
				return nil, errors.New("강의 링크를 확인하세요")
			}
		}
		for i := range q.Files {
			q.Files[i].ID = id()
		}
		row := SharedPost{ID: id(), Author: me, Date: q.Date, Text: q.Text, Ask: q.Ask, Next: q.Next, Created: time.Now().UTC().Format(time.RFC3339Nano), Files: q.Files, Lectures: q.Lectures}
		empty := strings.TrimSpace(q.Text+q.Next+q.Ask) == "" && len(q.Lectures)+len(q.Files) == 0
		if q.Post != "" {
			i := slices.IndexFunc(r.Posts, func(v SharedPost) bool { return v.ID == q.Post && v.Author == me })
			if i < 0 {
				return nil, errAccess
			}
			if q.Secret != r.Posts[i].Created {
				return nil, errors.New("다른 기기에서 편집했습니다. 새로고침 후 다시 시도하세요")
			}
			row.ID = q.Post
			row.Files = append(r.Posts[i].Files, row.Files...)
			if empty && len(row.Files) == 0 {
				return nil, errors.New("공유할 기록이나 자료를 선택하세요")
			}
			if len(row.Files) > 20 {
				return nil, errors.New("게시물당 자료는 20개까지 지원합니다")
			}
			// A reply stays in its thread whatever the request says, as older apps send no parent.
			row.Parent = r.Posts[i].Parent
			if e := r.thread(&row); e != nil {
				return nil, e
			}
			r.Posts[i] = row
			for j := range r.Posts {
				if r.Posts[j].Parent == row.ID {
					r.Posts[j].Date = row.Date
				}
			}
		} else if empty {
			return nil, errors.New("공유할 기록이나 자료를 선택하세요")
		} else {
			row.Parent = q.Parent
			if e := r.thread(&row); e != nil {
				return nil, e
			}
			r.Posts = append(r.Posts, row)
		}
		d.Rooms[r.ID] = r
	case "remove":
		if !member {
			return nil, errAccess
		}
		i := slices.IndexFunc(r.Posts, func(v SharedPost) bool { return v.ID == q.Post && (v.Author == me || owner) })
		if i < 0 {
			return nil, errAccess
		}
		// Nobody removes what others wrote without having been told, as in an older app or when a reply came just now.
		replies := 0
		for _, v := range r.Posts {
			if v.Parent == q.Post {
				replies++
			}
		}
		if replies > q.Replies {
			return nil, errors.New("이 글에 새 댓글이 있습니다. 앱을 업데이트하거나 댓글을 확인한 뒤 다시 지우세요")
		}
		r.Posts = slices.DeleteFunc(r.Posts, func(v SharedPost) bool { return v.ID == q.Post || v.Parent == q.Post })
		d.Rooms[r.ID] = r
	case "signout":
		// Signing out of a waiting account withdraws the request.
		if p.Waiting != 0 {
			d.forget(me)
		}
		delete(d.Tokens, digest(q.Secret))
		return Obj{"name": d.Name}, nil
	case "revoke":
		if !p.Admin || !peer {
			return nil, errAccess
		}
		if q.Peer == d.Host {
			return nil, errors.New("서버 컴퓨터의 계정은 접근을 취소할 수 없습니다")
		}
		for k, c := range d.Codes {
			if c.User == q.Peer {
				delete(d.Codes, k)
			}
		}
		for k, v := range d.Rooms {
			v.People = slices.DeleteFunc(v.People, func(w string) bool { return w == q.Peer })
			if v.Owner == q.Peer {
				if len(v.People) > 0 {
					v.Owner = v.People[0]
				} else {
					delete(d.Rooms, k)
					continue
				}
			}
			d.Rooms[k] = v
		}
		clear(d.Codes)
		d.Edges = slices.DeleteFunc(d.Edges, func(e Relationship) bool { return e.From == q.Peer || e.To == q.Peer })
		d.forget(q.Peer)
	default:
		return nil, errors.New("지원하지 않는 서버 작업입니다")
	}
	// Someone over the limit can still take things back.
	if growing(q.Op) && !p.Admin && d.weight(me) > max(memberLimit, before) {
		return nil, errors.New("한 사람이 올릴 수 있는 글의 한도를 넘었습니다. 오래된 글을 지우거나 서버 관리자에게 문의하세요")
	}
	out := d.visible(me)
	if q.Op == "create" {
		out["opened"] = r.ID
	}
	return out, nil
}

// thread gives a reply the date of the post it answers.
func (r Room) thread(row *SharedPost) error {
	if row.Parent == "" {
		return nil
	}
	i := slices.IndexFunc(r.Posts, func(v SharedPost) bool { return v.ID == row.Parent && v.Parent == "" })
	if i < 0 {
		return errors.New("원래 글이 삭제되어 댓글을 올릴 수 없습니다")
	}
	row.Date = r.Posts[i].Date
	return nil
}
func usedFiles(d HubData) map[string]bool {
	u := map[string]bool{}
	for _, r := range d.Rooms {
		for _, p := range r.Posts {
			for _, f := range p.Files {
				u[f.SHA] = true
			}
		}
	}
	return u
}
func (h *Hub) receive(q HubRequest, r io.Reader) (string, error) {
	var sum int64
	if free, e := diskFree(h.root); e == nil && free < 5<<30 {
		return "", errors.New("서버 저장 공간이 부족합니다. 서버 관리자에게 알려 주세요")
	}
	if len(q.Files) > 20 {
		return "", errors.New("자료는 20개까지 올릴 수 있습니다")
	}
	tmp, e := os.MkdirTemp(h.root, ".sharing-")
	if e != nil {
		return "", errors.New("서버 저장 공간을 확인하세요")
	}
	for _, f := range q.Files {
		if !hashRE.MatchString(f.SHA) || f.Size < 0 || f.Size > shareFileLimit || safeName(f.Name) != f.Name || !validKind(f.Kind) || sum+f.Size > postLimit {
			os.RemoveAll(tmp)
			return "", errors.New("파일 크기와 이름을 확인하세요. 파일당 128 MiB, 게시물당 256 MiB까지입니다")
		}
		n, s, e := writeBlob(filepath.Join(tmp, f.SHA), io.LimitReader(r, f.Size), f.Size)
		if e != nil || n != f.Size || s != f.SHA {
			os.RemoveAll(tmp)
			return "", errors.New("자료 수신 실패 또는 중복 파일입니다")
		}
		sum += n
	}
	return tmp, nil
}
func (h *Hub) apply(q HubRequest, token string, r io.Reader) (Obj, *os.File, error) {
	entering := q.Op == "join" || q.Op == "signup" || q.Op == "login"
	h.Lock()
	h.db.expire()
	me := h.db.Tokens[digest(token)]
	if !entering && me == "" {
		h.Unlock()
		return nil, nil, errAccess
	}
	// Before any body is read or a file is written.
	if !entering && h.db.People[me].Waiting != 0 && q.Op != "get" && q.Op != "signout" {
		h.Unlock()
		return nil, nil, errWaiting
	}
	if q.Op == "join" {
		invite, ok := h.db.Codes[digest(q.Invite)]
		if !ok || invite.Until < time.Now().Unix() {
			h.Unlock()
			return nil, nil, errors.New("사용했거나 만료된 초대입니다. 새 코드를 요청하세요")
		}
	}
	if q.Op == "publish" && !slices.Contains(h.db.Rooms[q.Room].People, me) {
		h.Unlock()
		return nil, nil, errAccess
	}
	key := h.db.Passwords[me].Journal
	h.Unlock()
	// The server computer never loses its own way in.
	if q.Op == "signout" && digest(token) == h.host {
		return nil, nil, errAccess
	}
	if strings.HasPrefix(q.Op, "journal") {
		return h.journal(me, digest(token)[:16], key, q, r)
	}
	if q.Op == "signup" || q.Op == "login" || q.Op == "password" {
		var e error
		if me, e = h.checkPassword(me, &q); e != nil {
			return nil, nil, e
		}
	}
	tmp := ""
	if q.Op == "publish" && len(q.Files) > 0 {
		var e error
		tmp, e = h.receive(q, r)
		if e != nil {
			return nil, nil, e
		}
		defer os.RemoveAll(tmp)
	}
	h.Lock()
	defer h.Unlock()
	if !entering && h.db.Tokens[digest(token)] != me {
		return nil, nil, errAccess
	}
	if q.Op == "get" {
		v := h.sizes(h.db.visible(me), h.db, me)
		v["external"] = h.relay.Verified
		v["address"] = h.relay.Address
		return v, nil, nil
	}
	if q.Op == "download" {
		x := h.db.Rooms[q.Room]
		if slices.Contains(x.People, me) {
			for _, p := range x.Posts {
				if p.ID == q.Post {
					for _, f := range p.Files {
						if f.ID == q.Peer {
							src, e := os.Open(filepath.Join(h.root, "objects", f.SHA))
							if e != nil {
								return nil, nil, errors.New("공유 자료를 열 수 없습니다")
							}
							return nil, src, nil
						}
					}
				}
			}
		}
		return nil, nil, errAccess
	}
	if q.Op == "password" {
		if e := h.newVaultKey(me, q.Key); e != nil {
			return nil, nil, e
		}
	}
	var next HubData
	b, _ := json.Marshal(h.db)
	if json.Unmarshal(b, &next) != nil {
		return nil, nil, errors.New("서버 상태를 읽을 수 없습니다")
	}
	if q.Op == "signout" {
		q.Secret = token
	}
	out, e := next.change(me, q)
	if e != nil {
		return nil, nil, e
	}
	added := []string{}
	committed := false
	defer func() {
		if !committed {
			for _, name := range added {
				os.Remove(name)
			}
		}
	}()
	if tmp != "" {
		path := filepath.Join(h.root, "objects")
		if os.MkdirAll(path, 0700) != nil {
			return nil, nil, errors.New("서버 저장 공간 오류")
		}
		for _, f := range q.Files {
			dst := filepath.Join(path, f.SHA)
			if e := verifyObject(dst, f); os.IsNotExist(e) {
				if os.Rename(filepath.Join(tmp, f.SHA), dst) != nil {
					return nil, nil, errors.New("자료를 서버에 저장하지 못했습니다")
				}
				added = append(added, dst)
			} else if e != nil {
				return nil, nil, errors.New("동일 자료의 기존 사본을 확인할 수 없습니다")
			}
		}
	}
	old := h.db
	limit := maxHubJSON
	if growing(q.Op) {
		limit = contentLimit
		if i, e := os.Stat(filepath.Join(h.root, "hub.json")); e == nil {
			limit = max(limit, int(i.Size()))
		}
	}
	if e = h.persist(next, limit); e != nil {
		return nil, nil, e
	}
	committed = true
	if q.Op == "signup" && !q.Waits {
		return nil, nil, errAsked
	}
	if out["people"] != nil {
		out = h.sizes(out, next, out["me"].(string)) // a new device has only now got its account
	}
	out["external"] = h.relay.Verified
	out["address"] = h.relay.Address
	if h.relay.Verified && (q.Op == "invite" || q.Op == "pair" || q.Op == "recover" || q.Op == "access") {
		out["relay"] = h.relay.Address
		out["certificate"] = h.relay.Cert
	}
	if q.Op == "login" {
		out["key"] = next.Passwords[me].Journal
	}
	if q.Op == "revoke" {
		h.vaults.Lock()
		os.RemoveAll(h.vaultDir(q.Peer))
		h.vaults.Unlock()
	}
	if q.Op == "remove" || q.Op == "revoke" {
		keep := usedFiles(next)
		for sha := range usedFiles(old) {
			if !keep[sha] {
				os.Remove(filepath.Join(h.root, "objects", sha))
			}
		}
	}
	return out, nil, nil
}
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) { h.serve(w, r, h.slots) }

// hubIdle keeps a member's connection open between the refreshes of an open space. A transfer that
// does not move for this long ends.
var hubIdle = 90 * time.Second // tests lower it

// transferTime allows for a slow way through a far proxy: at least 32 KB per second.
func transferTime(size int64) time.Duration {
	return 4*time.Minute + time.Duration(size>>15)*time.Second
}

// moving renews the short deadline of a transfer at every step, up to the end of its whole time.
type moving struct {
	io.Reader
	io.Writer
	deadline func(time.Time) error
	end      time.Time
}

func (m moving) step() {
	next := time.Now().Add(hubIdle)
	if next.After(m.end) {
		next = m.end
	}
	_ = m.deadline(next)
}
func (m moving) Read(p []byte) (int, error)  { m.step(); return m.Reader.Read(p) }
func (m moving) Write(p []byte) (int, error) { m.step(); return m.Writer.Write(p) }

// serve takes the caller's slots, so busy visitors from outside never block the server's own network.
func (h *Hub) serve(w http.ResponseWriter, r *http.Request, slots chan struct{}) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if r.Method != "POST" || r.URL.Path != "/dayfolio/v1" || r.Header.Get("Origin") != "" || !hubAddr(ip) || r.Header.Get("Content-Type") != "application/octet-stream" {
		http.NotFound(w, r)
		return
	}
	n, e := strconv.Atoi(r.Header.Get("Dayfolio-Meta"))
	if e != nil || n < 2 || n > 1<<20 || r.ContentLength < int64(n) || r.ContentLength > int64(n)+postLimit {
		http.Error(w, "invalid request", 400)
		return
	}
	// The request itself must arrive quickly. Only an upload after it may take long.
	conn := http.NewResponseController(w)
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var q HubRequest
	b := make([]byte, n)
	if _, e = io.ReadFull(r.Body, b); e != nil || json.Unmarshal(b, &q) != nil {
		http.Error(w, "invalid request", 400)
		return
	}
	if q.Op == "journal-file" || q.Op == "journal-file-put" {
		slots = h.transfers
	} else if strings.HasPrefix(q.Op, "journal") {
		slots = h.journals
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		http.Error(w, "busy", 429)
		return
	}
	end := time.Now().Add(transferTime(r.ContentLength))
	body := moving{Reader: r.Body, deadline: conn.SetReadDeadline, end: end}
	body.step()
	_ = conn.SetWriteDeadline(end.Add(time.Minute))
	auth, authorized := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !authorized {
		auth = ""
	}
	v, file, e := h.apply(q, auth, body)
	if e == nil && file != nil {
		defer file.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		if s, e := file.Stat(); e == nil {
			io.Copy(moving{Writer: w, deadline: conn.SetWriteDeadline, end: time.Now().Add(transferTime(s.Size()))}, file)
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if e != nil {
		w.WriteHeader(400)
		v = Obj{"error": fmt.Sprint(e)}
	}
	json.NewEncoder(w).Encode(v)
}
