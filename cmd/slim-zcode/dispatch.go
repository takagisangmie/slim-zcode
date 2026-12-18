package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
	"zcode/internal/provider"
	"zcode/internal/tools"
)

func (a *app) dispatch(ctx context.Context, b call) (string, error) {
	o := b.Input
	file := first(str(o, "file_path"), str(o, "path"))
	s := a.session
	switch b.Name {
	case "Read":
		data, e := a.fs.Read(file)
		if e != nil {
			return "", e
		}
		lines := strings.Split(string(data), "\n")
		start := min(len(lines), max(0, number(o, "offset", 1)-1))
		return strings.Join(lines[start:start+min(len(lines)-start, max(1, number(o, "limit", 2000)))], "\n"), nil
	case "Write", "Edit":
		change, e := a.fs.Update(file, b.Name == "Edit", o)
		if e != nil {
			return "", e
		}
		s.Changes = append(s.Changes, change)
		return "Updated " + file, a.save()
	case "Bash":
		cmd := first(str(o, "command"), str(o, "cmd"))
		if cmd == "" {
			return "", errors.New("missing command")
		}
		return tools.Run(ctx, a.fs.Root, cmd, "", time.Duration(min(300000, max(1, number(o, "timeout", 120000))))*time.Millisecond)
	case "Grep", "Glob":
		return a.fs.Search(ctx, str(o, "path"), str(o, "pattern"), b.Name == "Grep")
	case "WebFetch":
		return a.fs.Fetch(ctx, str(o, "url"))
	case "TodoWrite":
		s.Todos = o["todos"]
		return encode(s.Todos), nil
	case "TodoRead":
		return encode(s.Todos), nil
	case "EnterPlanMode":
		s.Mode = "plan"
		return s.Mode, a.save()
	case "ExitPlanMode":
		s.Mode = "default"
		return s.Mode, a.save()
	case "AskUserQuestion":
		if a.ask == nil {
			return "", errors.New("no interactive user")
		}
		return a.ask(first(str(o, "question"), encode(o)))
	case "Agent":
		if a.child {
			return "", errors.New("nested agents unavailable")
		}
		kind := first(str(o, "subagent_type"), str(o, "type"), "general-purpose")
		child := *a
		child.child = true
		child.usage = provider.Usage{}
		child.session = &Session{ID: rand.Text(), Model: s.Model, Mode: s.Mode}
		switch kind {
		case "fork":
			child.session = clone(s)
			// Parent is awaiting this batch of results. Never forward an orphan call.
			if n := len(child.session.Messages); n > 0 && child.session.Messages[n-1].Role == "assistant" {
				child.session.Messages = child.session.Messages[:n-1]
			}
			child.session.Changes = nil
		case "Explore":
			child.session.Mode = "plan"
		case "general-purpose":
		default:
			return "", errors.New("unknown agent type")
		}
		msg, e := child.message(str(o, "prompt"))
		if e != nil {
			return "", e
		}
		child.session.Messages = append(child.session.Messages, msg)
		reply, e := child.loop(ctx)
		s.Changes = append(s.Changes, child.session.Changes...)
		a.usage.Input += child.usage.Input
		a.usage.Output += child.usage.Output
		a.usage.Cached += child.usage.Cached
		return reply, e
	case "Skill":
		p := a.skills()[first(str(o, "skill"), str(o, "name"))]
		if p == "" {
			return "", errors.New("unknown skill")
		}
		data, e := os.ReadFile(p)
		return string(data), e
	case "ToolSearch":
		q := strings.ToLower(strings.TrimPrefix(str(o, "query"), "select:"))
		var found []provider.Tool
		for _, t := range catalog {
			if strings.Contains(strings.ToLower(t.Name+" "+t.Description), q) {
				found = append(found, t)
			}
		}
		return encode(found), nil
	case "CronCreate":
		if str(o, "cron") == "" || str(o, "prompt") == "" {
			return "", errors.New("cron and prompt required")
		}
		if _, err := matches(str(o, "cron"), time.Now()); err != nil {
			return "", err
		}
		if s.Jobs == nil {
			s.Jobs = map[string]Object{}
		}
		id := rand.Text()
		s.Jobs[id] = o
		return id, a.save()
	case "CronList":
		return encode(s.Jobs), nil
	case "CronDelete":
		id := str(o, "id")
		if _, ok := s.Jobs[id]; !ok {
			return "", errors.New("unknown cron id")
		}
		delete(s.Jobs, id)
		return id, a.save()
	case "ListSessions":
		return encode(a.list()), nil
	case "ReadSession":
		other, e := a.readSession(str(o, "session_id"))
		if e != nil {
			return "", e
		}
		return encode(other.Messages), nil
	case "WaitForMcpServers":
		for _, name := range names(a.cfg.Servers) {
			if _, e := a.connect(ctx, name); e != nil {
				return "", e
			}
		}
		return encode(names(a.cfg.Servers)), nil
	case "list_mcp_tools", "call_mcp_tool", "list_resources", "read_resource":
		return a.mcp(ctx, b)
	}
	return "", fmt.Errorf("unknown tool %q", b.Name)
}
