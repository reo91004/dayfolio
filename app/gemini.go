package main

// Gemini answers through agy, the command line tool of Google's Antigravity. It has no switch for its own tools, so
// it runs with a folder of settings made for that run: an agent without tools, this program's MCP server alone, and
// rules that refuse files, commands and addresses to whatever is left. The user's own rules, hooks, plugins and servers
// stay out. The login stays where agy keeps it.

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const geminiAgent = `---
name: dayfolio
description: Answers questions and translates inside Dayfolio.
tools: []
mainAgent: true
subagent: false
inheritMcp: true
---
You answer questions and translate inside Dayfolio, a research journal, as each message says.
`

// geminiBase makes the folder of settings for one run, and the two arguments that bind agy to it.
func geminiBase() (dir string, args []string, e error) {
	home, e := os.UserHomeDir()
	if e != nil {
		return "", nil, e
	}
	cache, e := os.UserCacheDir()
	if e != nil {
		return "", nil, e
	}
	cache = filepath.Join(cache, "Dayfolio")
	if e = os.MkdirAll(cache, 0700); e != nil {
		return "", nil, e
	}
	if dir, e = os.MkdirTemp(cache, "gemini-"); e != nil {
		return "", nil, e
	}
	// Where the login and the conversations are. agy takes only the way there from the folder of settings.
	data, e := filepath.Rel(dir, filepath.Join(home, ".gemini", "antigravity-cli"))
	return dir, []string{"--gemini_dir=" + dir, "--app_data_dir=" + data}, e
}

// geminiArgs fills that folder, which goes when the run ends. A message goes to standard input here, too.
func geminiArgs(exe string, mcp []string, session, model, effort string) ([]string, error) {
	dir, args, e := geminiBase()
	if e != nil {
		return nil, e
	}
	servers := Obj{}
	if mcp != nil {
		// agy tells its model only the names of the tools, unless they are marked like this.
		tools := Obj{}
		for _, t := range append(append(toolsList(true), folderTools()...), paperTools()...) {
			tools[t["name"].(string)] = Obj{"eager": true}
		}
		servers["dayfolio"] = Obj{"command": exe, "args": mcp, "env": Obj{"SSH_AUTH_SOCK": os.Getenv("SSH_AUTH_SOCK")}, "tools": tools}
	}
	rules := Obj{"permissions": Obj{"allow": []string{"mcp(dayfolio/*)"}, "deny": []string{"command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)"}}}
	server, _ := json.Marshal(Obj{"mcpServers": servers})
	settings, _ := json.Marshal(rules)
	for file, text := range map[string][]byte{"config/agents/dayfolio.md": []byte(geminiAgent), "config/mcp_config.json": server, "settings.json": settings} {
		if e = atom(filepath.Join(dir, filepath.FromSlash(file)), text); e != nil {
			return nil, e
		}
	}
	args = append(args, "--print=", "--input-format", "stream-json", "--output-format", "stream-json", "--no-server", "--disable-slash-commands",
		"--settings", filepath.Join(dir, "settings.json"), "--agent", "dayfolio",
		// The name that agy shows stays when a new version of the model comes.
		"--model", "Gemini "+strings.ToUpper(model[:1])+model[1:]+" ("+map[string]string{"low": "Low", "medium": "Medium", "high": "High", "xhigh": "XHigh"}[effort]+")")
	if session != "" {
		args = append(args, "--conversation", session)
	}
	return args, nil
}

func geminiPrompt(text string) string {
	b, _ := json.Marshal(Obj{"event": "user", "message": Obj{"role": "user", "content": text}})
	return string(b) + "\n"
}

// geminiLine reads one line of agy's stream-json. halt ends the program: it uses a tool that it must not have.
func (a *reply) geminiLine(b []byte, halt func()) {
	var v struct {
		Event string
		ID    string `json:"conversation_id"`
		Init  struct{ Agent string }
		Step  struct {
			Index int    `json:"step_index"`
			State string `json:"state"`
			Type  string `json:"step_type"`
			Text  string `json:"text_delta"`
			Tool  struct {
				Name       string
				Parameters map[string]any
			} `json:"tool_info"`
		} `json:"step_update"`
		Result struct{ Status, Error string }
	}
	json.Unmarshal(b, &v)
	switch v.Event {
	case "init":
		if a.session = v.ID; v.Init.Agent != "dayfolio" {
			a.failure = "unbound: " + v.Init.Agent + "\n"
			halt()
		}
	case "step_update":
		s := v.Step
		if s.Text != "" {
			if s.Index != a.part {
				a.paragraph()
			}
			a.part = s.Index
			a.text(s.Text)
		}
		if s.Type == "tool" && s.State == "ACTIVE" {
			// These four are left to an agent without tools. The second way to a server knows only that of this program, which
			// has no resources, and there are no tasks.
			if name, own := strings.CutPrefix(s.Tool.Name, "mcp_dayfolio_"); own {
				a.step(name, s.Tool.Parameters)
			} else if s.Tool.Name == "call_mcp_tool" {
				name, _ = s.Tool.Parameters["ToolName"].(string)
				given, _ := s.Tool.Parameters["Arguments"].(map[string]any)
				a.step(name, given)
			} else if !slices.Contains([]string{"list_resources", "read_resource", "manage_task"}, s.Tool.Name) {
				a.failure = "unbound: " + s.Tool.Name + "\n"
				halt()
			}
		}
	case "result":
		if v.Result.Status != "SUCCESS" && a.failure == "" {
			a.failure = v.Result.Error + " " + v.Result.Status
		}
	}
}

// forget removes the conversation of a translation, which would stand among the user's own in agy. base is from geminiBase.
func (a *reply) forget(path string, base []string) {
	if !ident.MatchString(a.session) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, append(base, "conversations", "clean", "--yes", a.session)...)
	cmd.Env = toolEnv(path)
	hideWindow(cmd)
	cmd.Run()
}
