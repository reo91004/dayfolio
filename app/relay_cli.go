package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// ServerFile is server-v2.json, where apps up to 1.8.2 look up a server.
type ServerFile struct {
	Address string `json:"address"`
	Cert    []byte `json:"cert"`
}

// For a headless Mac mini: configure the running desktop's loopback API without
// copying its private URL into a terminal command, shell history or a log.
func relayCLI(root string, args []string) error {
	if len(args) != 1 {
		return errors.New("Dayfolio relay HOST:PORT | status | off | json")
	}
	if args[0] == "json" {
		var b RoomBook
		if e := readConfig(filepath.Join(root, "rooms.json"), &b); e != nil {
			return e
		}
		if !b.Relay.Verified {
			return errors.New("외부 연결을 먼저 켜세요")
		}
		out, e := json.MarshalIndent(ServerFile{b.Relay.Address, b.Relay.Cert}, "", "  ")
		fmt.Println(string(out))
		return e
	}
	url, e := os.ReadFile(filepath.Join(root, ".active"))
	if e != nil || !localURL.Match(url) {
		return errors.New("이 컴퓨터에서 먼저 Dayfolio 공동 공간 서버를 켜세요")
	}
	v := Request{Op: "relay", Host: args[0]}
	if args[0] == "off" {
		v.Op = "relay-off"
	}
	if args[0] == "status" {
		v.Op = ""
	}
	b, _ := json.Marshal(v)
	req, e := http.NewRequest("POST", string(url)+"api/host", bytes.NewReader(b))
	if e != nil {
		return errors.New("로컬 주소를 확인할 수 없습니다")
	}
	req.Header.Set("X-Dayfolio", "1")
	req.Header.Set("Content-Type", "application/json")
	c := http.Client{Timeout: 24 * time.Second, Transport: &http.Transport{}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := c.Do(req)
	if e != nil {
		return errors.New("로컬 앱을 확인해 주세요")
	}
	defer res.Body.Close()
	var out struct {
		Error, Relay              string
		Host, Running, RelayReady bool
	}
	if json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&out) != nil {
		return errors.New("로컬 응답이 올바르지 않습니다")
	}
	if out.Error != "" {
		return errors.New(out.Error)
	}
	if !out.Host {
		return errors.New("서버 컴퓨터에서 실행해 주세요")
	}
	if out.RelayReady {
		fmt.Println("외부 초대 사용 중 ·", out.Relay)
	} else if out.Running {
		fmt.Println("내부 연결만 사용 중")
	} else {
		fmt.Println("서버 중지 상태")
	}
	return nil
}
