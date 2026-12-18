package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"zcode/internal/provider"
	"zcode/internal/security"
	"zcode/internal/tools"
)

type call = provider.Block

func str(o Object, n string) string { return tools.Str(o, n) }
func number(o Object, k string, d int) int {
	if x, ok := o[k].(float64); ok {
		return int(x)
	}
	return d
}
func unpack(b call) call {
	if b.Name == "DeferredToolCall" {
		o := b.Input
		b.Name = first(str(o, "name"), str(o, "tool_name"))
		b.Input, _ = o["arguments"].(Object)
		if b.Input == nil {
			b.Input, _ = o["input"].(Object)
		}
		if b.Name == "DeferredToolCall" || b.Input == nil {
			b.InputError = "invalid deferred call"
		}
	}
	return b
}

var simple = regexp.MustCompile("^[a-zA-Z0-9_./ -]+$")

func readCommand(line string) bool {
	line = strings.TrimSpace(line)
	if !simple.MatchString(line) {
		return false
	}
	f := strings.Fields(line)
	switch f[0] {
	case "git":
		if len(f) < 2 || (f[1] != "status" && f[1] != "diff") {
			return false
		}
		for _, s := range f[2:] {
			switch s {
			case "--short", "-s", "--stat", "--name-only", "--cached", "--staged", "--porcelain", "--":
			default:
				if strings.HasPrefix(s, "-") || !filepath.IsLocal(s) {
					return false
				}
			}
		}
	case "ls", "cat", "pwd":
		for _, s := range f[1:] {
			if f[0] == "ls" && (s == "-la" || s == "-l" || s == "-a") {
				continue
			}
			if !filepath.IsLocal(s) || strings.HasPrefix(s, "-") {
				return false
			}
		}
	default:
		return false
	}
	return true
}
func safe(b call) bool {
	switch b.Name {
	case "Read", "Glob", "Grep", "WebFetch", "TodoRead", "ListSessions", "ReadSession", "Skill", "ToolSearch", "CronList":
		return true
	case "Bash":
		return readCommand(str(b.Input, "command"))
	}
	return false
}

// Only a contiguous group of readers may overlap. Indexing results by
// original position preserves the model's call/result correspondence.
func schedule(calls []call, parallel func(call) bool, run func(call) call) []call {
	result := make([]call, len(calls))
	slots := make(chan struct{}, 10)
	var wg sync.WaitGroup
	for i, b := range calls {
		if !parallel(b) {
			wg.Wait()
			result[i] = run(b)
			continue
		}
		slots <- struct{}{}
		wg.Add(1)
		go func() { defer wg.Done(); defer func() { <-slots }(); result[i] = run(b) }()
	}
	wg.Wait()
	return result
}
func (a *app) rule(b call) string { return first(a.cfg.Permissions[b.Name], a.cfg.Permissions["*"]) }
func (a *app) permit(b call) error {
	for attempt := 0; attempt < 6; attempt++ {
		mode := a.session.Mode
		rule := a.rule(b)
		read := safe(b)
		if read && b.Name == "Bash" {
			fields := strings.Fields(str(b.Input, "command"))
			for _, part := range fields[1:] {
				if strings.HasPrefix(part, "-") {
					continue
				}
				if _, err := a.fs.Resolve(part); err != nil {
					return err
				}
			}
		}
		edit := b.Name == "Write" || b.Name == "Edit"
		switch b.Name {
		case "AskUserQuestion", "EnterPlanMode", "TodoWrite":
			read = true
		case "Agent":
			read = str(b.Input, "subagent_type") == "Explore"
		case "ExitPlanMode":
			if mode != "plan" {
				return errors.New("not in plan mode")
			}
			if a.child {
				return errors.New("child cannot leave planning")
			}
			rule = "ask"
		}
		if a.rule(b) == "deny" || mode == "plan" && !read && b.Name != "ExitPlanMode" {
			return fmt.Errorf("%s denied in %s mode", b.Name, mode)
		}
		switch rule {
		case "allow":
			return nil
		case "":
			if read || mode == "bypass" || edit && mode == "accept-edits" {
				return nil
			}
		case "ask":
		default:
			return errors.New("invalid permission")
		}
		if a.ask == nil || mode == "dont-ask" {
			return fmt.Errorf("%s needs approval", b.Name)
		}
		key := b.Name + encode(b.Input)
		if b.Name != "ExitPlanMode" && a.approved[key] {
			return nil
		}
		res, e := a.ask(fmt.Sprintf("%s in %s\n%s\n[y/s/e/n] once / session for these arguments / edit JSON / no", b.Name, a.fs.Root, encode(b.Input)))
		if e != nil {
			return e
		}
		switch strings.ToLower(res) {
		case "y", "yes":
			return nil
		case "s":
			if b.Name != "ExitPlanMode" {
				a.approved[key] = true
			}
			return nil
		case "e":
			raw, e := a.ask("New argument object (JSON):")
			if e != nil {
				return e
			}
			var replacement Object
			if json.Unmarshal([]byte(raw), &replacement) != nil || replacement == nil || b.Input == nil {
				return errors.New("invalid replacement arguments")
			}
			clear(b.Input)
			for k, v := range replacement {
				b.Input[k] = v
			}
		// Reclassify the replacement before confirming it.
		default:
			return fmt.Errorf("%s declined by user", b.Name)
		}
	}
	return errors.New("too many argument revisions")
}
func (a *app) hook(ctx context.Context, event string, data Object) error {
	for _, line := range a.cfg.Hooks[event] {
		data["hook_event_name"] = event
		data["session_id"] = a.session.ID
		out, e := tools.Run(ctx, a.fs.Root, line, security.Redact(encode(data))+"\n", 30*time.Second)
		if e != nil {
			return fmt.Errorf("%s: %w %s", event, e, clip(out, 500))
		}
	}
	return nil
}
func (a *app) execute(ctx context.Context, b call) call {
	result := call{Type: "tool_result", ToolUseID: b.ID}
	var e error
	if b.InputError != "" {
		e = errors.New(b.InputError)
	} else {
		e = a.permit(b)
	}
	event := Object{"tool_name": b.Name, "tool_input": b.Input}
	if e == nil {
		e = a.hook(ctx, "PreToolUse", event)
	}
	if e == nil {
		result.Content, e = a.dispatch(ctx, b)
		event["tool_response"] = result.Content
		if e != nil {
			event["error"] = e.Error()
		}
		e = errors.Join(e, a.hook(ctx, "PostToolUse", event))
	}
	if e != nil {
		result.IsError = true
		result.Content += "\n" + e.Error()
	}
	result.Content = clip(security.Redact(result.Content), 64000)
	return result
}
func (a *app) loop(ctx context.Context) (string, error) {
	s := a.session
	var reply strings.Builder
	repeats := map[string]int{}
	cuts := 0
	for range 64 {
		req := provider.Request{System: s.System, Model: s.Model, Messages: s.Messages, Tools: catalog}
		client := a.client
		var pending string
		if a.stream {
			client.Delta = func(kind, text string) {
				if kind != "text" {
					return
				}
				ready, tail := security.RedactChunk(pending + text)
				pending = tail
				if ready != "" {
					a.emit(Object{"type": "delta", "text": ready})
				}
			}
		}
		r, e := client.Do(ctx, req)
		if pending != "" && e == nil {
			a.emit(Object{"type": "delta", "text": pending})
		}
		if e != nil {
			return reply.String(), e
		}
		a.usage.Input += r.Usage.Input
		a.usage.Output += r.Usage.Output
		a.usage.Cached += r.Usage.Cached
		var calls []call
		for i, b := range r.Message.Content {
			r.Message.Content[i].Text = security.Redact(b.Text)
			if b.Type == "tool_use" {
				b = unpack(b)
				k := b.Name + encode(b.Input)
				repeats[k]++
				if repeats[k] == 3 {
					a.emit(Object{"type": "warning", "message": "repeated tool", "name": b.Name})
				}
				if repeats[k] >= 4 {
					b.InputError = "Repeated call blocked. Use a different approach."
				}
				if repeats[k] >= 6 {
					return reply.String(), errors.New("repeated tool limit")
				}
				calls = append(calls, b)
			}
		}
		if text := r.Message.Plain(); text != "" {
			reply.WriteString(text)
			a.emit(Object{"type": "assistant", "text": text})
		}
		if len(r.Message.Content) > 0 {
			s.Messages = append(s.Messages, r.Message)
		}
		if len(calls) > 0 {
			results := schedule(calls, func(b call) bool {
				return safe(b) && a.rule(b) != "ask" && len(a.cfg.Hooks["PreToolUse"])+len(a.cfg.Hooks["PostToolUse"]) == 0
			}, func(b call) call { return a.execute(ctx, b) })
			s.Messages = append(s.Messages, provider.Message{Role: "user", Content: results})
			for i, v := range results {
				a.emit(Object{"type": "tool_result", "name": calls[i].Name, "result": v})
			}
			if e = a.save(); e != nil {
				return reply.String(), e
			}
		}
		if r.StopReason == provider.MaxTokensReason {
			if cuts >= 2 {
				return reply.String(), errors.New("output truncated after two continuations")
			}
			cuts++
			s.Messages = append(s.Messages, provider.Text("user", "Continue from the cutoff without repeating completed work."))
			continue
		}
		if len(calls) == 0 {
			return reply.String(), nil
		}
	}
	return reply.String(), errors.New("turn limit reached")
}
