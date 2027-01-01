package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// A signed-in Notion account is reached through Notion's hosted MCP server.

var notionClient = &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

var errRefused = errors.New("token refused")

// mcpPost sends one JSON-RPC message. The reply is plain JSON or an event stream.
func mcpPost(ctx context.Context, token, session string, msg Obj) (json.RawMessage, string, error) {
	body, _ := json.Marshal(msg)
	req, e := http.NewRequestWithContext(ctx, "POST", notionAuth+"/mcp", bytes.NewReader(body))
	if e != nil {
		return nil, "", e
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2025-06-18")
	if session != "" {
		req.Header.Set("Mcp-Session-Id", session)
	}
	res, e := notionClient.Do(req)
	if e != nil {
		return nil, "", errors.New("Notion에 연결할 수 없습니다")
	}
	defer res.Body.Close()
	if res.StatusCode == 401 {
		return nil, "", errRefused
	}
	if res.StatusCode >= 300 {
		return nil, "", fmt.Errorf("Notion 응답 오류 (%d)", res.StatusCode)
	}
	if session == "" {
		session = res.Header.Get("Mcp-Session-Id")
	}
	if msg["id"] == nil {
		return nil, session, nil
	}
	var reply struct {
		ID     any
		Result json.RawMessage
		Error  *struct{ Message string }
	}
	limited := io.LimitReader(res.Body, 16<<20)
	if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		lines := bufio.NewScanner(limited)
		lines.Buffer(make([]byte, 64<<10), 16<<20)
		var data []byte
		for lines.Scan() {
			if s, ok := strings.CutPrefix(lines.Text(), "data:"); ok {
				data = append(data, strings.TrimPrefix(s, " ")...)
			} else if lines.Text() == "" && len(data) > 0 {
				// Notifications may come before the answer.
				if json.Unmarshal(data, &reply) == nil && reply.ID != nil {
					break
				}
				data = nil
			}
		}
		if reply.ID == nil {
			json.Unmarshal(data, &reply)
		}
	} else {
		json.NewDecoder(limited).Decode(&reply)
	}
	if reply.Error != nil {
		return nil, "", fmt.Errorf("Notion · %s", reply.Error.Message)
	}
	if reply.Result == nil {
		return nil, "", errors.New("Notion 응답을 확인할 수 없습니다")
	}
	return reply.Result, session, nil
}

func mcpCall(ctx context.Context, token, name string, args Obj) (string, error) {
	_, session, e := mcpPost(ctx, token, "", Obj{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": Obj{"protocolVersion": "2025-06-18", "capabilities": Obj{}, "clientInfo": Obj{"name": "Dayfolio", "version": version}}})
	if e != nil {
		return "", e
	}
	if _, _, e = mcpPost(ctx, token, session, Obj{"jsonrpc": "2.0", "method": "notifications/initialized"}); e != nil {
		return "", e
	}
	raw, _, e := mcpPost(ctx, token, session, Obj{"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": Obj{"name": name, "arguments": args}})
	if e != nil {
		return "", e
	}
	var r struct {
		IsError bool
		Content []struct{ Type, Text string }
	}
	if e = json.Unmarshal(raw, &r); e != nil {
		return "", errors.New("Notion 응답을 확인할 수 없습니다")
	}
	text := ""
	for _, c := range r.Content {
		if c.Type == "text" {
			text += c.Text
		}
	}
	if r.IsError {
		return "", toolRefused(text)
	}
	return text, nil
}

// toolRefused is Notion saying no to a call, so nothing was done. Other errors leave that open.
type toolRefused string

func (e toolRefused) Error() string { return fmt.Sprintf("Notion · %.300s", string(e)) }

// notionTool calls a tool with the signed-in account and renews a refused token once.
func (db *Store) notionTool(ctx context.Context, name string, args Obj) (string, error) {
	token, e := db.access(ctx, "notion", "")
	if e != nil {
		return "", e
	}
	out, e := mcpCall(ctx, token, name, args)
	if errors.Is(e, errRefused) {
		if token, e = db.access(ctx, "notion", token); e != nil {
			return "", e
		}
		out, e = mcpCall(ctx, token, name, args)
	}
	if errors.Is(e, errRefused) {
		return "", signInAgain("notion")
	}
	return out, e
}

func (db *Store) notionSearch(ctx context.Context, query string) (Obj, error) {
	if strings.TrimSpace(query) == "" {
		return nil, errors.New("찾을 페이지 제목을 입력하세요")
	}
	out, e := db.notionTool(ctx, "notion-search", Obj{"query": query, "query_type": "internal"})
	if e != nil {
		return nil, e
	}
	var r struct {
		Results []struct{ ID, Title, URL, Type string }
	}
	if json.Unmarshal([]byte(out), &r) != nil {
		return nil, errors.New("Notion 검색 결과를 읽을 수 없습니다")
	}
	pages := []Obj{}
	for _, p := range r.Results {
		if pageID(p.URL) != "" {
			pages = append(pages, Obj{"title": p.Title, "url": p.URL})
		}
	}
	return Obj{"pages": pages}, nil
}

func (db *Store) notionPage(ctx context.Context, page, title, content string, write bool) (Obj, error) {
	p := pageID(page)
	if p == "" {
		return nil, errors.New("Notion 페이지를 골라 주세요")
	}
	if write {
		if strings.TrimSpace(title) == "" || strings.TrimSpace(content) == "" {
			return nil, errors.New("제목과 내용이 필요합니다")
		}
		out, e := db.notionTool(ctx, "notion-create-pages", Obj{"parent": Obj{"page_id": p}, "pages": []Obj{{"properties": Obj{"title": title}, "content": content}}})
		if e != nil {
			return nil, e
		}
		var r struct{ Pages []struct{ URL string } }
		if json.Unmarshal([]byte(out), &r) != nil || len(r.Pages) == 0 || r.Pages[0].URL == "" {
			return nil, errors.New("생성 결과를 확인할 수 없습니다. 재시도 전 Notion을 확인하세요")
		}
		return Obj{"url": r.Pages[0].URL}, nil
	}
	out, e := db.notionTool(ctx, "notion-fetch", Obj{"id": p})
	if e != nil {
		return nil, e
	}
	var r struct {
		Text, URL string
		Truncated bool
	}
	if json.Unmarshal([]byte(out), &r) != nil || r.Text == "" {
		return nil, errors.New("Notion 페이지 본문을 읽을 수 없습니다")
	}
	// The page body sits between content tags, after the page's path and properties.
	text := r.Text
	if _, body, ok := strings.Cut(text, "<content>"); ok {
		if end := strings.LastIndex(body, "</content>"); end >= 0 {
			text = strings.TrimSpace(body[:end])
		}
	}
	return Obj{"text": text, "url": notionAddress(p), "truncated": r.Truncated || strings.Contains(text, "<unknown ")}, nil
}
