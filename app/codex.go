package main

// Codex answers through its app server, which takes requests and tells what comes of them, one JSON object per line.
// `codex exec` is simpler, but sends an answer only once it is whole, and that takes half a minute for a page.

import (
	"encoding/json"
	"io"
	"slices"
	"strconv"
	"strings"
)

type appServer struct {
	*reply
	in      io.WriteCloser
	asked   []string // the methods of the requests, which are numbered from 1
	session string   // to go on with, if there is one
	model   string   // as in models, and then its full name
	prompt  string
	own     string // the model of the user's settings
	off     Obj    // the user's own servers, switched off
}

// found is what comes back for a request.
type found struct {
	Config struct {
		Model   string
		Servers map[string]json.RawMessage `json:"mcp_servers"`
	}
	Data   []codexModel // the newest first
	Thread struct{ ID string }
}

type codexModel struct {
	ID        string
	IsDefault bool
	Programs  struct{ Cyber []string } `json:"availableAccessPrograms"`
}

// OpenAI lets those who work on security ask with fewer refusals, by the name of Daybreak. It is given to an account,
// and not for every model.
const daybreak = "daybreakBlue"

func (s *appServer) send(v Obj) { json.NewEncoder(s.in).Encode(v) }

func (s *appServer) ask(method string, params Obj) {
	s.asked = append(s.asked, method)
	s.send(Obj{"id": len(s.asked), "method": method, "params": params})
}

// line reads one line and asks for what comes next. The program ends when nothing more can be asked.
func (s *appServer) line(b []byte) {
	type trouble struct{ Message string }
	var v struct {
		ID     json.RawMessage
		Method string
		Result found
		Error  trouble
		Params struct {
			Delta string
			Item  struct {
				Type, Tool string
				Arguments  map[string]any
			}
			Turn struct {
				Status string
				Error  trouble
			}
			Error     trouble
			WillRetry bool
		}
	}
	json.Unmarshal(b, &v)
	switch v.Method {
	case "":
		if n, e := strconv.Atoi(string(v.ID)); e == nil && n > 0 && n <= len(s.asked) {
			s.answered(s.asked[n-1], v.Error.Message, v.Result)
		}
	case "item/started":
		switch v.Params.Item.Type {
		case "agentMessage":
			s.paragraph()
		case "mcpToolCall":
			s.step(v.Params.Item.Tool, v.Params.Item.Arguments)
		}
	case "item/agentMessage/delta":
		s.text(v.Params.Delta)
	case "error":
		if !v.Params.WillRetry {
			s.failure = v.Params.Error.Message
		}
	case "turn/completed":
		if s.failure = ""; v.Params.Turn.Status == "failed" {
			s.failure = v.Params.Turn.Error.Message + " failed"
		}
		if s.once {
			s.in.Close()
		} else {
			s.ask("thread/archive", Obj{"threadId": s.reply.session}) // or it would stand among the user's own in Codex
		}
	default:
		if v.ID != nil { // it asks the user something, and there is no one to answer
			s.send(Obj{"id": v.ID, "error": Obj{"code": -32601, "message": "not supported"}})
		}
	}
}

func (s *appServer) answered(method, trouble string, v found) {
	if trouble != "" && method != "thread/unarchive" { // that is one that was never put away
		if method != "thread/archive" {
			s.failure = method + " " + trouble
		}
		if method == "thread/resume" {
			s.reply.session = "" // it is gone, and any other trouble leaves it
		}
		s.in.Close()
		return
	}
	switch method {
	case "initialize":
		s.send(Obj{"method": "initialized"})
		s.ask("config/read", Obj{"includeLayers": false})
	case "config/read":
		s.off = Obj{}
		for name := range v.Config.Servers {
			if s.once || name != "dayfolio" {
				s.off["mcp_servers."+name+".enabled"] = false
			}
		}
		s.own = v.Config.Model
		s.ask("model/list", Obj{})
	case "model/list":
		// Always by its name: a conversation keeps the model of its last answer until another one is named.
		if s.daybreak {
			v.Data = slices.DeleteFunc(v.Data, func(m codexModel) bool { return !slices.Contains(m.Programs.Cyber, daybreak) })
		}
		if s.model = s.named(v.Data); s.daybreak && s.model == "" {
			s.failure = "daybreak:"
			for _, m := range v.Data {
				s.failure += " " + m.ID
			}
			s.in.Close()
			return
		}
		if s.session == "" {
			s.ask("thread/start", Obj{"config": s.off, "ephemeral": s.once})
		} else {
			s.ask("thread/unarchive", Obj{"threadId": s.session})
		}
	case "thread/unarchive":
		s.ask("thread/resume", Obj{"threadId": s.session, "config": s.off, "excludeTurns": true})
	case "thread/start", "thread/resume":
		s.reply.session = v.Thread.ID
		turn := Obj{"threadId": v.Thread.ID, "model": s.model, "input": []Obj{{"type": "text", "text": s.prompt, "text_elements": []Obj{}}}}
		if s.daybreak {
			turn["cyberAccessProgram"] = daybreak
		}
		s.ask("turn/start", turn)
	case "thread/archive":
		s.in.Close()
	}
}

// named finds the newest model of the chosen family. Without one it is the model of the user's own settings or, as in
// Codex itself, the default. With Daybreak the list has only the models that know it, and nothing else will do.
func (s *appServer) named(list []codexModel) string {
	for _, m := range list {
		if s.model != "" && strings.HasSuffix(m.ID, "-"+s.model) {
			return m.ID
		}
	}
	if s.daybreak {
		if s.model != "" || len(list) == 0 {
			return ""
		}
		if !slices.ContainsFunc(list, func(m codexModel) bool { return m.ID == s.own }) {
			return list[0].ID
		}
	}
	if s.own != "" {
		return s.own
	}
	for _, m := range list {
		if m.IsDefault {
			return m.ID
		}
	}
	return ""
}
