package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDelegation(t *testing.T) {
	for _, kind := range []string{"Explore", "general-purpose", "fork"} {
		a := fixture(t)
		a.session.Mode = "bypass"
		var calls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) == 1 {
				fmt.Fprintln(w, `{"choices":[{"message":{"tool_calls":[{"id":"w","function":{"name":"Write","arguments":"{\"file_path\":\"note\",\"content\":\"x\"}"}}]}}]}`)
			} else {
				fmt.Fprintln(w, `{"choices":[{"message":{"content":"done"}}]}`)
			}
		}))
		a.client.BaseURL = srv.URL
		r := a.execute(t.Context(), call{Name: "Agent", Input: Object{"subagent_type": kind, "prompt": "try"}})
		srv.Close()
		if r.IsError || r.Content != "done" {
			t.Fatal(kind, r)
		}
		_, e := os.Stat(filepath.Join(a.fs.Root, "note"))
		if (kind == "Explore") != os.IsNotExist(e) {
			t.Fatal(kind, e)
		}
		if kind != "Explore" && len(a.session.Changes) != 1 {
			t.Error("missing delegated file history")
		}
	}
}
func TestCatalogAndState(t *testing.T) {
	a := fixture(t)
	a.session.Mode = "bypass"
	names := map[string]bool{}
	for _, entry := range catalog {
		if names[entry.Name] || entry.Schema["properties"] == nil {
			t.Fatal(entry.Name)
		}
		names[entry.Name] = true
	}
	if len(names) != 26 {
		t.Fatal(len(names))
	}
	writeFile(t, filepath.Join(a.fs.Root, ".agents", "skills", "inspect", "SKILL.md"), "example")
	invoke := func(name string, input Object) string {
		t.Helper()
		r := a.execute(t.Context(), unpack(call{Name: name, Input: input}))
		if r.IsError {
			t.Fatal(name, r)
		}
		return r.Content
	}
	if invoke("Skill", Object{"skill": "inspect"}) != "example" {
		t.Fatal("missing skill")
	}
	if !strings.Contains(invoke("ToolSearch", Object{"query": "todo"}), "TodoWrite") {
		t.Fatal("lookup")
	}
	invoke("DeferredToolCall", Object{"name": "TodoWrite", "arguments": Object{"todos": []any{Object{"title": "work"}}}})
	id := invoke("CronCreate", Object{"prompt": "run", "cron": "0 1 * * *"})
	if err := a.restore("last"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(invoke("TodoRead", nil), "work") || !strings.Contains(invoke("CronList", nil), id) {
		t.Fatal("state missing")
	}
	if a.session.Mode != "default" || !a.execute(t.Context(), call{Name: "CronDelete", Input: Object{"id": id}}).IsError {
		t.Fatal("implicit bypass restored")
	}
	a.cfg.Permissions = map[string]string{"CronDelete": "allow"}
	invoke("CronDelete", Object{"id": id})
	if strings.Contains(invoke("CronList", nil), id) {
		t.Fatal("task not removed")
	}
}
func TestHookOrdering(t *testing.T) {
	a := fixture(t)
	a.session.Mode = "bypass"
	a.cfg.Hooks = map[string][]string{}
	for _, kind := range []string{"PreToolUse", "PostToolUse", "Stop"} {
		line := "cat >> events"
		if runtime.GOOS == "windows" {
			line = "[Console]::In.ReadToEnd() | Add-Content -Encoding UTF8 events"
		}
		a.cfg.Hooks[kind] = []string{line}
	}
	r := a.execute(t.Context(), call{Name: "Write", Input: Object{"file_path": "example", "content": "one"}})
	if r.IsError {
		t.Fatal(r)
	}
	if e := a.hook(t.Context(), "Stop", Object{}); e != nil {
		t.Fatal(e)
	}
	data, e := a.fs.Read("events")
	if e != nil {
		t.Fatal(e)
	}
	for _, v := range []string{"PreToolUse", "PostToolUse", "Stop"} {
		_, tail, found := strings.Cut(string(data), v)
		if !found {
			t.Fatal(fmt.Sprintf("missing %s", v), string(data))
		}
		data = []byte(tail)
	}
	a.cfg.Hooks["PreToolUse"] = []string{"exit 2"}
	if !a.execute(t.Context(), call{Name: "Write", Input: Object{"file_path": "example", "content": "two"}}).IsError {
		t.Fatal("pre hook didn't block")
	}
	if b, e := a.fs.Read("example"); e != nil || string(b) != "one" {
		t.Fatal("unexpected write")
	}
}
