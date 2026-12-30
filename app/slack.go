package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type SlackConfig struct {
	Channel  string `json:"channel"`
	Name     string `json:"name"`
	Auto     bool   `json:"auto"`
	Thursday bool   `json:"thursday"`
	All      bool   `json:"all"`
}

var channelID = regexp.MustCompile(`^[CG][A-Z0-9]{6,22}$`)
var slackRoot = "https://slack.com/api/"
var slackClient = &http.Client{Timeout: 3 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

//go:embed slack-app.json
var slackManifest string

// slackAppURL opens Slack's "new app" page with the manifest filled in.
func slackAppURL() string {
	return "https://api.slack.com/apps?new_app=1&manifest_json=" + strings.ReplaceAll(url.QueryEscape(slackManifest), "+", "%20")
}

func readConfig(path string, target any) error {
	raw, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		return e
	}
	return json.Unmarshal(raw, target)
}
func saveConfig(path string, v any) error {
	b, e := json.MarshalIndent(v, "", "  ")
	if e != nil {
		return e
	}
	return atom(path, b)
}
func (db *Store) loadIntegrations() error {
	db.slack.Thursday = true
	db.slackToken = strings.TrimSpace(os.Getenv("DAYFOLIO_SLACK_TOKEN"))
	if e := readConfig(db.path("slack.json"), &db.slack); e != nil {
		return e
	}
	if e := db.loadLinks(); e != nil {
		return e
	}
	if e := readConfig(db.path("sync.json"), &db.journal); e != nil {
		return e
	}
	if db.journal.V < syncFormat {
		// Version 1.9 dropped days on which only the items were arranged. Nobody removed them.
		n := db.clone()
		for d, v := range db.journal.Entries {
			if _, here := n.Entries[d]; !here && v.blank() && !v.empty() {
				n.Entries[d] = v
			}
		}
		if len(n.Entries) > len(db.s.Entries) {
			if e := db.commit(n); e != nil {
				return e
			}
		}
	}
	db.journal.upgrade()
	if e := readConfig(db.path("notion-sync.json"), &db.mirror); e != nil {
		return e
	}
	e := readConfig(db.path("rooms.json"), &db.sharing)
	db.member.Store(db.sharing.Client.Token)
	return e
}

// slackToken holds only the one from the environment. Signed-in and pasted tokens are in the
// secret store.
func (db *Store) slackInfo() Obj {
	l, ok := db.linked("slack")
	return Obj{"channel": db.slack.Channel, "name": db.slack.Name, "auto": db.slack.Auto, "all": db.slack.All, "thursday": db.slack.Thursday, "hasToken": db.slackToken != "" || ok && !l.Expired}
}
func (db *Store) slackAccess(ctx context.Context) (string, error) {
	t, e := db.access(ctx, "slack", "")
	if t == "" && e == nil {
		db.Lock()
		defer db.Unlock()
		t = db.slackToken
	}
	return t, e
}
func (db *Store) configureSlack(v Request) (Obj, error) {
	p := SlackConfig{Channel: strings.TrimSpace(v.Channel), Name: v.Title, Auto: v.Auto, Thursday: v.Thursday, All: v.Mode == "all"}
	t := strings.TrimSpace(v.Token)
	if v.Forget {
		p, t = SlackConfig{Thursday: true}, ""
	}
	if (p.Channel != "" || p.Auto) && !channelID.MatchString(p.Channel) {
		return nil, errors.New("Slack 채널을 골라 주세요")
	}
	revoked := true
	var e error
	if v.Forget {
		revoked, e = db.unlink(context.Background(), "slack")
	} else if t != "" {
		e = db.pasted("slack", t)
	}
	if e != nil {
		return nil, e
	}
	db.Lock()
	defer db.Unlock()
	if v.Forget {
		db.slackToken = ""
	}
	if l, ok := db.linked("slack"); p.Auto && db.slackToken == "" && (!ok || l.Expired) {
		return nil, errors.New("자동 전송을 켜려면 Slack을 먼저 연결하세요")
	}
	if e := saveConfig(db.path("slack.json"), p); e != nil {
		return nil, e
	}
	db.slack = p
	info := db.slackInfo()
	info["revoked"] = revoked
	return info, nil
}

// slackChannels lists the channels the connected account can post in, which means the ones it is in.
func (db *Store) slackChannels(ctx context.Context) (Obj, error) {
	tok, e := db.slackAccess(ctx)
	if e != nil {
		return nil, e
	}
	if tok == "" {
		return nil, errors.New("Slack을 먼저 연결하세요")
	}
	found := []Obj{}
	form := url.Values{"types": {"public_channel,private_channel"}, "exclude_archived": {"true"}, "limit": {"200"}}
	for {
		r, e := slackCall(ctx, "conversations.list", tok, form)
		if e != nil {
			return nil, e
		}
		for _, c := range r.Channels {
			if c.Member && !c.Archived && channelID.MatchString(c.ID) {
				found = append(found, Obj{"id": c.ID, "name": c.Name})
			}
		}
		if r.Meta.Cursor == "" {
			break
		}
		form.Set("cursor", r.Meta.Cursor)
	}
	slices.SortFunc(found, func(a, b Obj) int { return strings.Compare(a["name"].(string), b["name"].(string)) })
	return Obj{"channels": found}, nil
}

type slackReply struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error"`
	FileID    string `json:"file_id"`
	UploadURL string `json:"upload_url"`
	Channels  []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Member   bool   `json:"is_member"`
		Archived bool   `json:"is_archived"`
	} `json:"channels"`
	Meta struct {
		Cursor string `json:"next_cursor"`
	} `json:"response_metadata"`
}

func slackCall(ctx context.Context, method, token string, form url.Values) (slackReply, error) {
	var r slackReply
	req, e := http.NewRequestWithContext(ctx, "POST", slackRoot+method, strings.NewReader(form.Encode()))
	if e != nil {
		return r, e
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Authorization", "Bearer "+token)
	res, e := slackClient.Do(req)
	if e != nil {
		return r, errors.New("Slack에 연결할 수 없습니다")
	}
	defer res.Body.Close()
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&r) != nil {
		return r, fmt.Errorf("Slack 응답을 확인할 수 없습니다 (%d)", res.StatusCode)
	}
	if res.StatusCode != 200 || !r.OK {
		msg := map[string]string{"missing_scope": "앱의 files:write, channels:read, groups:read 권한을 확인하세요", "not_in_channel": "채널에 Slack 앱을 초대하세요", "channel_not_found": "채널과 접근 권한을 확인하세요", "invalid_auth": "Slack 연결을 다시 확인하세요", "token_revoked": "Slack을 다시 연결해 주세요", "ratelimited": "잠시 후 다시 시도하세요"}[r.Error]
		if msg == "" {
			msg = r.Error
		}
		return r, fmt.Errorf("Slack에서 요청을 거절했습니다. %s", msg)
	}
	return r, nil
}
func (p SlackConfig) eligible(v Request, f File) bool {
	ext := strings.ToLower(filepath.Ext(f.Name))
	if (ext != ".ppt" && ext != ".pptx") || p.Channel != v.Channel || !channelID.MatchString(v.Channel) {
		return false
	}
	if !v.Auto {
		return true
	}
	day, e := time.Parse("2006-01-02", v.Date)
	return p.Auto && (p.All || v.Mode == "deck") && e == nil && (!p.Thursday || day.Weekday() == time.Thursday)
}
func (db *Store) sendSlack(ctx context.Context, v Request) (Obj, error) {
	db.slackMu.Lock()
	defer db.slackMu.Unlock()
	db.Lock()
	f, ok := db.find(v.Date, v.ID)
	cfg := db.slack
	db.Unlock()
	if !ok || !cfg.eligible(v, f) {
		return nil, errors.New("전송 설정 또는 PPT 파일을 확인해 주세요")
	}
	tok, e := db.slackAccess(ctx)
	if e != nil {
		return nil, e
	}
	if tok == "" {
		return nil, errors.New("외부 연동에서 Slack을 연결하세요")
	}
	key := db.path("slack-receipts", v.Channel+"-"+f.SHA)
	if _, e := os.Stat(key); e == nil {
		return Obj{"duplicate": true}, nil
	} else if !os.IsNotExist(e) {
		return nil, e
	}
	if _, e := os.Stat(key + ".pending"); e == nil && v.Auto {
		return nil, errors.New("이전 전송 결과가 불확실합니다. 채널을 확인한 뒤 필요할 때만 수동 전송하세요")
	}
	if f.Size == 0 {
		return nil, errors.New("빈 발표 파일입니다")
	}
	if e := verifyObject(db.file(v.Date, f), f); e != nil {
		return nil, e
	}
	file, e := os.Open(db.file(v.Date, f))
	if e != nil {
		return nil, e
	}
	defer file.Close()
	begin, e := slackCall(ctx, "files.getUploadURLExternal", tok, url.Values{"filename": {f.Name}, "length": {strconv.FormatInt(f.Size, 10)}})
	if e != nil {
		return nil, e
	}
	u, e := url.Parse(begin.UploadURL)
	if e != nil || u.Scheme != "https" || u.User != nil || !strings.HasSuffix(u.Hostname(), ".slack.com") || !ident.MatchString(begin.FileID) {
		return nil, errors.New("Slack 업로드 주소가 올바르지 않습니다")
	}
	// No token goes to the single-use upload URL.
	req, e := http.NewRequestWithContext(ctx, "POST", begin.UploadURL, io.LimitReader(file, f.Size))
	if e != nil {
		return nil, errors.New("업로드 요청 오류")
	}
	req.ContentLength = f.Size
	req.Header.Set("Content-Type", "application/octet-stream")
	res, e := slackClient.Do(req)
	if e != nil {
		return nil, errors.New("Slack 파일 업로드 연결 실패")
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("파일 업로드 실패 (%d)", res.StatusCode)
	}
	files, _ := json.Marshal([]Obj{{"id": begin.FileID, "title": f.Name}})
	if e = atom(key+".pending", []byte(begin.FileID)); e != nil {
		return nil, e
	}
	_, e = slackCall(ctx, "files.completeUploadExternal", tok, url.Values{"files": {string(bytes.TrimSpace(files))}, "channel_id": {v.Channel}})
	if e != nil {
		return nil, fmt.Errorf("게시 여부를 Slack에서 확인하세요. %w", e)
	}
	if e = os.Rename(key+".pending", key); e != nil {
		return nil, errors.New("전송은 완료했지만 로컬 전송 이력을 저장하지 못했습니다")
	}
	return Obj{"sent": true}, nil
}
