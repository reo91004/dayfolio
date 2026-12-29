package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type SlackConfig struct {
	Channel  string `json:"channel"`
	Auto     bool   `json:"auto"`
	Thursday bool   `json:"thursday"`
	All      bool   `json:"all"`
}

var channelID = regexp.MustCompile(`^[CG][A-Z0-9]{6,22}$`)
var slackRoot = "https://slack.com/api/"
var slackClient = &http.Client{Timeout: 3 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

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
	return readConfig(db.path("rooms.json"), &db.sharing)
}
func (db *Store) slackInfo() Obj {
	return Obj{"channel": db.slack.Channel, "auto": db.slack.Auto, "all": db.slack.All, "thursday": db.slack.Thursday, "hasToken": db.slackToken != ""}
}
func (db *Store) configureSlack(v Request) (Obj, error) {
	db.Lock()
	defer db.Unlock()
	p := SlackConfig{Channel: strings.TrimSpace(v.Channel), Auto: v.Auto, Thursday: v.Thursday, All: v.Mode == "all"}
	t := db.slackToken
	if v.Token != "" {
		t = strings.TrimSpace(v.Token)
	}
	if v.Forget {
		t = ""
		p = SlackConfig{Thursday: true}
	}
	if (p.Channel != "" || p.Auto) && !channelID.MatchString(p.Channel) {
		return nil, errors.New("채널 이름 대신 C 또는 G로 시작하는 Slack 채널 ID를 입력하세요")
	}
	if p.Auto && t == "" {
		return nil, errors.New("자동 전송을 켜려면 앱의 봇 토큰이 필요합니다")
	}
	if e := saveConfig(db.path("slack.json"), p); e != nil {
		return nil, e
	}
	db.slack = p
	db.slackToken = t
	return db.slackInfo(), nil
}

type slackReply struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error"`
	FileID    string `json:"file_id"`
	UploadURL string `json:"upload_url"`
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
		msg := map[string]string{"missing_scope": "앱의 files:write 권한을 확인하세요", "not_in_channel": "채널에 Slack 앱을 초대하세요", "channel_not_found": "채널 ID와 앱 접근 권한을 확인하세요", "invalid_auth": "봇 토큰을 확인하세요", "token_revoked": "토큰이 만료되었거나 폐기되었습니다"}[r.Error]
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
	cfg, tok := db.slack, db.slackToken
	db.Unlock()
	if !ok || !cfg.eligible(v, f) {
		return nil, errors.New("전송 설정 또는 PPT 파일을 확인해 주세요")
	}
	if tok == "" {
		return nil, errors.New("연동 관리에서 Slack 봇 토큰을 다시 입력하세요")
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
	// No bot token goes to the single-use upload URL.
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
