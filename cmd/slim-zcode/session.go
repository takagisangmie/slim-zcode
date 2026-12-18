package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"zcode/internal/provider"
	"zcode/internal/security"
	"zcode/internal/tools"
)

type Session struct {
	ID, Parent, Model, Mode, System string
	Updated                         int64
	Messages                        []provider.Message
	History                         []string
	Hashes                          map[string]string
	Changes                         []tools.Change
	Todos                           any
	Jobs                            map[string]Object
	Seen                            map[string]string
}
type summary struct {
	ID, Parent, Mode, Model string
	Updated                 int64
}

func (a *app) save() error {
	if a.child {
		return nil
	}
	a.session.Updated = time.Now().UnixNano()
	return security.WritePrivate(filepath.Join(a.dir, a.session.ID+".json"), a.session)
}
func (a *app) list() []summary {
	entries, _ := os.ReadDir(a.dir)
	var all = []summary{}
	for _, entry := range entries {
		if !entry.Type().IsRegular() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		var s summary
		if load(filepath.Join(a.dir, entry.Name()), &s) == nil && s.ID != "" {
			all = append(all, s)
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Updated > all[j].Updated })
	return all
}
func (a *app) readSession(id string) (*Session, error) {
	if id == "last" {
		all := a.list()
		if len(all) == 0 {
			return nil, errors.New("no previous session")
		}
		id = all[0].ID
	}
	if len(id) < 8 || filepath.Base(id) != id || !filepath.IsLocal(id) {
		return nil, errors.New("invalid session id")
	}
	var s Session
	if e := load(filepath.Join(a.dir, id+".json"), &s); e != nil {
		return nil, e
	}
	if s.ID != id {
		return nil, errors.New("session not found")
	}
	return &s, nil
}
func (a *app) restore(id string) error {
	s, e := a.readSession(id)
	if e == nil {
		if s.Mode == "bypass" {
			s.Mode = "default"
		}
		a.approved = map[string]bool{}
		a.session = s
	}
	return e
}
func (a *app) local(line string) (string, bool, error) {
	s := a.session
	cmd, arg, _ := strings.Cut(line, " ")
	arg = strings.TrimSpace(arg)
	if line == "sessions list" {
		cmd = "/branches"
	}
	if line == "fork" {
		cmd = "/fork"
	}
	result := ""
	switch cmd {
	case "/help", "/cmd":
		return commands + "\nsessions list · /mode " + modes + " · /rewind N · /export [file]", true, nil
	case "/exit":
		return "", true, nil
	case "/status":
		return fmt.Sprintf("session=%s model=%s provider=%s mode=%s shell=%s", s.ID, s.Model, a.client.Provider, s.Mode, tools.ShellName()), true, nil
	case "/history":
		return strings.Join(s.History, "\n"), true, nil
	case "/branches":
		return encode(a.list()), true, nil
	case "/mcp":
		return encode(names(a.cfg.Servers)), true, nil
	case "/skills":
		return encode(names(a.skills())), true, nil
	case "/export":
		text := security.Redact(encode(s.Messages))
		if arg == "" {
			return text, true, nil
		}
		if s.Mode == "plan" {
			return "", true, errors.New("leave plan mode before writing export")
		}
		p, e := a.fs.Resolve(arg)
		if e != nil {
			return "", true, e
		}
		f, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return "", true, e
		}
		_, e = f.WriteString(text)
		ce := f.Close()
		return arg, true, errors.Join(e, ce)
	case "/fork":
		a.approved = map[string]bool{}
		s.Parent = s.ID
		s.ID = rand.Text()
		s.Seen = nil
		s.Changes = nil
		result = s.ID
	case "/model":
		if arg != "" {
			s.Model = arg
		}
		result = s.Model
	case "/mode", "/plan":
		if cmd == "/plan" {
			arg = "plan"
			if s.Mode == "plan" {
				arg = "default"
			}
		}
		if arg != "" {
			if !slices.Contains(strings.Fields(modes), arg) {
				return "", true, errors.New("invalid mode")
			}
			s.Mode = arg
		}
		result = s.Mode
	case "/clear":
		s.Messages = nil
		s.System = ""
		s.Hashes = nil
		result = "Context cleared"
	case "/compact":
		var lines []string
		for _, m := range s.Messages {
			if v := m.Plain(); v != "" {
				lines = append(lines, m.Role+" "+clip(v, 500))
			}
		}
		s.Messages = nil
		if len(lines) > 0 {
			s.Messages = []provider.Message{provider.Text("user", "Conversation digest\n"+strings.Join(lines[max(0, len(lines)-12):], "\n"))}
		}
		s.System = ""
		s.Hashes = nil
		result = "Context compacted"
	case "/rewind":
		if s.Mode == "plan" {
			return "", true, errors.New("leave plan mode before rewinding")
		}
		n, e := strconv.Atoi(arg)
		if e != nil || n < 1 || n > len(s.Changes) {
			return "", true, fmt.Errorf("rewind expects 1..%d", len(s.Changes))
		}
		for range n {
			i := len(s.Changes) - 1
			if e = a.fs.Undo(s.Changes[i]); e != nil {
				return "", true, e
			}
			s.Changes = s.Changes[:i]
			if e = a.save(); e != nil {
				return "", true, e
			}
		}
		result = fmt.Sprintf("Rewound %d edits", n)
	default:
		if strings.HasPrefix(cmd, "/") {
			return "Unknown command " + cmd + ". Try " + nearest(cmd) + " or use // to send literal text.", true, nil
		}
		return "", false, nil
	}
	return result, true, a.save()
}
func names[T any](m map[string]T) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
func (a *app) skills() map[string]string {
	out := map[string]string{}
	for _, root := range []string{a.home, a.fs.Root} {
		for _, prefix := range []string{".agents", ".zcode"} {
			dir := filepath.Join(prefix, "skills")
			safe, e := security.Safe(root, dir, false)
			if e != nil {
				continue
			}
			dirs, _ := os.ReadDir(safe)
			for _, d := range dirs {
				name := d.Name()
				p := filepath.Join(dir, name, "SKILL.md")
				if !d.IsDir() {
					if !strings.HasSuffix(name, ".md") {
						continue
					}
					p = filepath.Join(dir, name)
					name = strings.TrimSuffix(name, ".md")
				}
				if file, e := security.Safe(root, p, false); e == nil {
					if st, e := os.Stat(file); e == nil && st.Mode().IsRegular() {
						out[name] = file
					}
				}
			}
		}
	}
	return out
}

const guidance = "You are slim-zcode, a command-line software engineer. Work from the user's objective and the files in this workspace. Inspect relevant code, apply focused changes, and check the result. Use exact tool inputs. Report observations, remaining uncertainty and any failed checks. When planning, identify dependencies and verification steps."

func (a *app) instructions() string {
	root := a.fs.Root
	dirs := []string{root}
	for d := root; ; d = filepath.Dir(d) {
		if _, e := os.Stat(filepath.Join(d, ".git")); e == nil {
			for p := root; p != d; {
				p = filepath.Dir(p)
				dirs = append(dirs, p)
			}
			break
		}
		if filepath.Dir(d) == d {
			break
		}
	}
	slices.Reverse(dirs)
	dirs = append([]string{filepath.Join(a.home, ".zcode")}, dirs...)
	s := a.session
	initial := s.System == ""
	if initial {
		s.System = guidance + "\nShell: " + tools.ShellName() + "\n" + a.appendix
	}
	next := map[string]string{}
	delta := ""
	for _, dir := range dirs {
		path := filepath.Join(dir, "AGENTS.md")
		st, e := os.Lstat(path)
		if e != nil || !st.Mode().IsRegular() {
			continue
		}
		b, e := os.ReadFile(path)
		if e != nil {
			continue
		}
		next[path] = tools.Hash(b)
		section := "\n" + path + "\n" + security.Redact(string(b))
		if initial {
			s.System += section
		} else if next[path] != s.Hashes[path] {
			delta += "[Instructions updated]" + section + "\n"
		}
	}
	for _, path := range names(s.Hashes) {
		if next[path] == "" {
			delta += "[Instructions no longer present] " + path + "\n"
		}
	}
	s.Hashes = next
	return delta
}
func (a *app) message(line string) (provider.Message, error) {
	m := provider.Text("user", security.Redact(line))
	paths, e := references(line)
	if e != nil {
		return m, e
	}
	for _, p := range paths {
		b, e := a.fs.Read(p)
		if e != nil {
			return m, e
		}
		mime := http.DetectContentType(b)
		if strings.HasPrefix(mime, "image/") {
			m.Content = append(m.Content, provider.Block{Type: "image", Image: &provider.Image{MIME: mime, Data: base64.StdEncoding.EncodeToString(b)}})
		} else {
			m.Content = append(m.Content, provider.Block{Type: "text", Text: p + "\n" + security.Redact(string(b))})
		}
	}
	m.Content[0].Text = a.instructions() + "[Mode: " + a.session.Mode + "]\n" + m.Content[0].Text
	return m, nil
}
func (a *app) input(ctx context.Context, line string) (string, error) {
	if strings.HasPrefix(line, "//") {
		line = line[1:]
	} else if v, ok, e := a.local(line); ok {
		return v, e
	}
	if line == "" {
		return "", errors.New("empty prompt")
	}
	if a.client.BaseURL == "" {
		return "", errors.New("set --base-url or ZCODE_BASE_URL")
	}
	m, e := a.message(line)
	if e != nil {
		return "", e
	}
	s := a.session
	s.History = append(s.History, security.Redact(line))
	s.Messages = append(s.Messages, m)
	reply, e := a.loop(ctx)
	if err := a.hook(ctx, "Stop", Object{"result": reply}); err != nil {
		e = errors.Join(e, err)
	}
	return reply, errors.Join(e, a.save())
}
func clone(s *Session) *Session {
	b, _ := json.Marshal(s)
	var c Session
	_ = json.Unmarshal(b, &c)
	return &c
}
