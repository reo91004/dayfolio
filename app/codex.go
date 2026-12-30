package main

// Codex answers through its app server, which takes requests and tells what comes of them, one JSON object per line.
// `codex exec` is simpler, but sends an answer only once it is whole, and that takes half a minute for a page.

import (
	"encoding/json"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
)

type appServer struct {
	*reply
	in      io.WriteCloser
	asked   []string // the methods of the requests, which are numbered from 1
	session string   // to go on with, if there is one
	model   string   // as in models, and then its full name
	effort  string
	prompt  string
	dir     string // where it runs
	own     string // the model of the user's settings
	off     Obj    // the user's own servers, switched off
	open    bool   // a paragraph is on its way
	from    int    // where it began in the text
	thread  chan string
	away    chan bool
}

// found is what comes back for a request.
type found struct {
	Config struct {
		Model   string
		Servers map[string]json.RawMessage `json:"mcp_servers"`
	}
	Data   []codexModel // in the order in which Codex offers them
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
		if string(v.ID) == `"stop"` {
			close(s.away)
		} else if n, e := strconv.Atoi(string(v.ID)); e == nil && n > 0 && n <= len(s.asked) {
			s.answered(s.asked[n-1], v.Error.Message, v.Result)
		}
	case "item/started":
		switch v.Params.Item.Type {
		case "agentMessage":
			if s.open { // the connection broke off, and Codex begins this one again
				s.Text = s.Text[:s.from]
				s.emit(Obj{"t": "again", "d": s.Text})
			}
			s.open, s.from = true, len(s.Text)
			s.paragraph()
		case "mcpToolCall":
			s.step(v.Params.Item.Tool, v.Params.Item.Arguments)
		}
	case "item/completed":
		if v.Params.Item.Type == "agentMessage" {
			s.open = false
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
		s.end()
	default:
		if v.ID != nil { // it asks the user something, and there is no one to answer
			s.send(Obj{"id": v.ID, "error": Obj{"code": -32601, "message": "not supported"}})
		}
	}
}

// end puts the conversation away, or it would stand among the user's own in Codex.
func (s *appServer) end() {
	if s.once {
		s.in.Close()
	} else {
		s.ask("thread/archive", Obj{"threadId": s.reply.session})
	}
}

// stop does the same for an answer that is not wanted any more, just before the program is ended.
func (s *appServer) stop() {
	select {
	case id := <-s.thread:
		s.send(Obj{"id": "stop", "method": "thread/archive", "params": Obj{"threadId": id}})
		select {
		case <-s.away:
		case <-time.After(time.Second):
		}
	default:
	}
}

func (s *appServer) answered(method, trouble string, v found) {
	if trouble != "" && !strings.Contains(trouble, "no archived rollout found") { // that is one that was not put away
		if method != "thread/archive" {
			s.failure = method + " " + trouble
		}
		if strings.Contains(trouble, "no rollout found") {
			s.reply.session = "" // it is gone, and any other trouble leaves it
		}
		if method == "turn/start" || method == "thread/resume" && s.reply.session != "" {
			s.end()
		} else {
			s.in.Close()
		}
		return
	}
	switch method {
	case "initialize":
		s.send(Obj{"method": "initialized"})
		s.ask("config/read", Obj{"includeLayers": false, "cwd": s.dir})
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
		if s.model = s.named(v.Data); s.model == "" {
			if s.failure = "models:"; s.daybreak {
				s.failure = "daybreak:"
			}
			for _, m := range v.Data {
				s.failure += " " + m.ID
			}
			s.failure += "\n" // what else the program says is not one of them
			s.in.Close()
			return
		}
		if s.session == "" {
			s.ask("thread/start", Obj{"config": s.off, "ephemeral": s.once})
		} else {
			s.thread <- s.session
			s.ask("thread/unarchive", Obj{"threadId": s.session})
		}
	case "thread/unarchive":
		s.ask("thread/resume", Obj{"threadId": s.session, "config": s.off, "excludeTurns": true})
	case "thread/start", "thread/resume":
		s.reply.session = v.Thread.ID
		if method == "thread/start" && !s.once {
			s.thread <- v.Thread.ID
		}
		turn := Obj{"threadId": v.Thread.ID, "model": s.model, "effort": s.effort, "input": []Obj{{"type": "text", "text": s.prompt, "text_elements": []Obj{}}}}
		if s.daybreak {
			turn["cyberAccessProgram"] = daybreak
		}
		s.ask("turn/start", turn)
	case "thread/archive":
		s.in.Close()
	}
}

// named finds the first model of the chosen family. Without a choice it is the model of the user's own settings or, as
// in Codex itself, the default. With Daybreak the list has only the models that know it, and nothing else will do.
func (s *appServer) named(list []codexModel) string {
	for _, m := range list {
		if s.model != "" && strings.HasSuffix(m.ID, "-"+s.model) {
			return m.ID
		}
	}
	if s.model != "" {
		return ""
	}
	if s.own != "" && (!s.daybreak || slices.ContainsFunc(list, func(m codexModel) bool { return m.ID == s.own })) {
		return s.own
	}
	for _, m := range list {
		if m.IsDefault || s.daybreak {
			return m.ID
		}
	}
	return ""
}
