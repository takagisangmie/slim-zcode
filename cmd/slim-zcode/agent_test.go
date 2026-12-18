package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"zcode/internal/provider"
	"zcode/internal/tools"
)

func fixture(t *testing.T) *app {
	t.Helper()
	a := &app{fs: &tools.Tools{Root: t.TempDir()}, dir: t.TempDir(), home: t.TempDir(), approved: map[string]bool{}, peers: map[string]*peer{}, emit: func(Object) {}, session: &Session{ID: "test-session", Mode: "default", Model: "mock"}, client: provider.Client{Provider: "openai", Key: "test-key"}}
	t.Cleanup(a.close)
	return a
}
func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}
func TestSnapshots(t *testing.T) {
	for _, family := range []string{"openai", "responses", "anthropic"} {
		t.Run(family, func(t *testing.T) {
			a := fixture(t)
			a.client.Provider = family
			base := a.fs.Root
			a.fs.Root = filepath.Join(base, "sub")
			writeFile(t, filepath.Join(base, ".git", "HEAD"), "mock")
			writeFile(t, filepath.Join(base, "AGENTS.md"), "root rules")
			writeFile(t, filepath.Join(a.home, ".zcode", "AGENTS.md"), "home rules")
			file := filepath.Join(a.fs.Root, "AGENTS.md")
			writeFile(t, file, "old instruction")
			var prevSystem, prevTools string
			var calls, systemChanges, toolChanges int
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body Object
				if e := json.NewDecoder(r.Body).Decode(&body); e != nil {
					t.Error(e)
					return
				}
				system := encode(body["system"])
				switch family {
				case "openai":
					system = encode(body["messages"].([]any)[0])
				case "responses":
					system = encode(body["instructions"])
				case "anthropic":
					if strings.Count(encode(body), `"cache_control"`) != 3 {
						t.Error("breakpoint count")
					}
				}
				toolsJSON := encode(body["tools"])
				if calls > 0 && calls < 3 {
					if prevSystem != system {
						systemChanges++
					}
					if prevTools != toolsJSON {
						toolChanges++
					}
				}
				if calls == 0 && (!strings.Contains(system, "home rules") || !strings.Contains(system, "root rules") || !strings.Contains(system, "old instruction")) {
					t.Error(system)
				}
				if calls == 1 && !strings.Contains(encode(body), "[Instructions updated]") {
					t.Error("missing delta")
				}
				if calls == 2 && !strings.Contains(encode(body), "[Instructions no longer present]") {
					t.Error("missing removal")
				}
				if calls == 3 && strings.Contains(system, "old instruction") {
					t.Error("stale snapshot")
				}
				prevSystem = system
				prevTools = toolsJSON
				calls++
				fmt.Fprint(w, map[string]string{"openai": `{"choices":[{"message":{"content":"ok"}}]}`, "responses": `{"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`, "anthropic": `{"content":[{"type":"text","text":"ok"}]}`}[family])
			}))
			defer srv.Close()
			a.client.BaseURL = srv.URL
			for _, s := range []string{"one", "two", "three", "/compact", "four"} {
				if s == "two" {
					writeFile(t, file, "new instruction")
				}
				if s == "three" {
					if e := os.Remove(file); e != nil {
						t.Fatal(e)
					}
				}
				if _, e := a.input(t.Context(), s); e != nil {
					t.Fatal(e)
				}
			}
			if calls != 4 || systemChanges != 0 || toolChanges != 0 {
				t.Fatal(calls, systemChanges, toolChanges)
			}
			t.Logf("leading system/tools mutations = %d/%d", systemChanges, toolChanges)
		})
	}
}
func TestSchedule(t *testing.T) {
	var active, peak, done atomic.Int32
	var calls []call
	for i := range 23 {
		calls = append(calls, call{ID: fmt.Sprint(i), Name: "Read"})
	}
	calls[20].Name = "Edit"
	gate := make(chan struct{})
	result := schedule(calls, safe, func(b call) call {
		if b.Name == "Edit" {
			if active.Load() != 0 || done.Load() != 20 {
				t.Error("missing serial barrier")
			}
			done.Add(1)
			return b
		}
		n := active.Add(1)
		for m := peak.Load(); n > m && !peak.CompareAndSwap(m, n); m = peak.Load() {
		}
		if n == 10 {
			select {
			case <-gate:
			default:
				close(gate)
			}
		}
		select {
		case <-gate:
		case <-time.After(time.Second):
			t.Error("no concurrency")
		}
		if (b.ID == "21" || b.ID == "22") && done.Load() < 21 {
			t.Error("writer overtaken")
		}
		active.Add(-1)
		done.Add(1)
		return b
	})
	if peak.Load() != 10 || done.Load() != 23 {
		t.Fatal(peak.Load(), done.Load())
	}
	for i, v := range result {
		if v.ID != fmt.Sprint(i) {
			t.Fatal(v)
		}
	}
	for _, cmd := range []string{"ls", "cat abc", "git status", "git diff --stat"} {
		if !readCommand(cmd) {
			t.Error(cmd)
		}
	}
	for _, cmd := range []string{"git diff --output=x", "cat ../x", "cat a; echo b", "ls | other", "rm f", "git add x", "cat /tmp/x"} {
		if readCommand(cmd) {
			t.Error(cmd)
		}
	}
}
func TestApprovals(t *testing.T) {
	for _, choice := range []string{"y", "s", "n"} {
		a := fixture(t)
		asked := 0
		a.ask = func(q string) (string, error) { asked++; return choice, nil }
		w := call{Name: "Write"}
		if (a.permit(w) == nil) != (choice != "n") {
			t.Fatal(choice)
		}
		_ = a.permit(w)
		if (asked == 1) != (choice == "s") {
			t.Fatal(choice, asked)
		}
		a.session.Mode = "plan"
		a.cfg.Permissions = map[string]string{"Write": "allow"}
		if a.permit(unpack(call{Name: "DeferredToolCall", Input: Object{"name": "Write", "arguments": Object{}}})) == nil {
			t.Fatal("deferred plan bypass")
		}
		if a.permit(call{Name: "ExitPlanMode"}) == nil && choice == "n" {
			t.Fatal("unapproved exit")
		}
	}
}
func TestEditApproval(t *testing.T) {
	a := fixture(t)
	answers := []string{"e", `{"file_path":"revised","content":"new"}`, "y"}
	a.ask = func(q string) (string, error) { v := answers[0]; answers = answers[1:]; return v, nil }
	result := a.execute(t.Context(), call{Name: "Write", Input: Object{"file_path": "old", "content": "old"}})
	if result.IsError || len(answers) != 0 {
		t.Fatal(result)
	}
	if b, e := a.fs.Read("revised"); e != nil || string(b) != "new" {
		t.Fatal(string(b), e)
	}
	if _, e := a.fs.Read("old"); !os.IsNotExist(e) {
		t.Fatal("original executed")
	}
}
func TestCronTick(t *testing.T) {
	a := fixture(t)
	now := time.Date(2026, 1, 5, 12, 15, 0, 0, time.UTC)
	for s, want := range map[string]bool{"*/15 * * * 1-5": true, "0 12 * * *": false, "15 12 * 1,2 1": true} {
		got, e := matches(s, now)
		if e != nil || got != want {
			t.Fatal(s, got, e)
		}
	}
	if _, e := matches("61 * * * *", now); e == nil {
		t.Fatal("invalid schedule accepted")
	}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		fmt.Fprint(w, `{"choices":[{"message":{"content":"scheduled"}}]}`)
	}))
	defer srv.Close()
	a.client.BaseURL = srv.URL
	a.session.Jobs = map[string]Object{"task": {"cron": "*/15 * * * *", "prompt": "check"}}
	for range 2 {
		if e := a.tick(t.Context(), now); e != nil {
			t.Fatal(e)
		}
	}
	if calls.Load() != 1 {
		t.Fatal("duplicate scheduling")
	}
}
func TestInput(t *testing.T) {
	a := fixture(t)
	a.fs.History = []string{"first", "second"}
	for in, want := range map[string]string{"\x1b[200~a\r\nb\x1b[201~\n": "a\nb", "\x1b[A\x1b[A\x1b[B\r": "second", "/he\t\n": "/help", "/cm\t\n": "/cmd"} {
		v, e := readPrompt(bufio.NewReader(strings.NewReader(in)), io.Discard, a.fs)
		if v != want || e != nil {
			t.Fatal(v, e)
		}
	}
	writeFile(t, filepath.Join(a.fs.Root, "中文 路径.txt"), "sample")
	writeFile(t, filepath.Join(a.fs.Root, "image.png"), "\x89PNG\r\n\x1a\nbytes")
	msg, e := a.message(`@"中文 路径.txt" @image.png`)
	if e != nil || len(msg.Content) != 3 || msg.Content[2].Image == nil || !strings.Contains(msg.Plain(), "sample") {
		t.Fatal(msg, e)
	}
}
func TestRPC(t *testing.T) {
	a := fixture(t)
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		fmt.Fprintln(w, `{"choices":[{"message":{"content":"hello"}}]}`)
	}))
	defer srv.Close()
	a.client.BaseURL = srv.URL
	input := `{"method":"subscribe","id":1}
{"method":"prompt","id":"R","params":{"text":"hi"}}
{"method":"prompt","id":"R2","retryOf":"R"}
`
	var out bytes.Buffer
	if e := a.rpc(t.Context(), strings.NewReader(input), &out); e != nil {
		t.Fatal(e)
	}
	if n.Load() != 1 || strings.Count(out.String(), `"type":"ack"`) != 3 || !strings.Contains(out.String(), `"type":"snapshot"`) || !strings.Contains(out.String(), `"duplicate":true`) {
		t.Fatal(out.String())
	}
	if e := a.restore("last"); e != nil {
		t.Fatal(e)
	}
	if e := a.rpc(t.Context(), strings.NewReader(input), &out); e != nil || n.Load() != 1 {
		t.Fatal(n.Load(), e)
	}
}
func TestLengthAndBreaker(t *testing.T) {
	for _, kind := range []string{"length", "repeat"} {
		a := fixture(t)
		var n atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n.Add(1)
			if kind == "length" {
				fmt.Fprint(w, `{"choices":[{"message":{"content":"x"},"finish_reason":"length"}]}`)
			} else {
				fmt.Fprint(w, `{"choices":[{"message":{"tool_calls":[{"id":"id","function":{"name":"TodoRead","arguments":"{}"}}]}}]}`)
			}
		}))
		a.client.BaseURL = srv.URL
		res, e := a.input(context.Background(), "test")
		srv.Close()
		if e == nil || kind == "length" && (n.Load() != 3 || res != "xxx") || kind == "repeat" && n.Load() != 6 {
			t.Fatal(kind, n.Load(), res, e)
		}
	}
}
