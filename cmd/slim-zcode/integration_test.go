package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"zcode/internal/security"
)

func binary(t *testing.T) string {
	t.Helper()
	if p := os.Getenv("ZCODE_CLONE_BIN"); p != "" {
		v, e := filepath.Abs(p)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	p := filepath.Join(t.TempDir(), "cli")
	if runtime.GOOS == "windows" {
		p += ".exe"
	}
	c := exec.Command("go", "build", "-buildvcs=false", "-o", p, ".")
	if output, e := c.CombinedOutput(); e != nil {
		t.Fatal(string(output), e)
	}
	return p
}
func TestStandalone(t *testing.T) {
	exe := binary(t)
	data, e := os.ReadFile(exe)
	if e != nil {
		t.Fatal(e)
	}
	lower := bytes.ToLower(data)
	for _, domain := range []string{"api.z.ai", "https://z.ai", "http://z.ai", "open.bigmodel.cn", "zcode.z.ai", "zcode-ai.com", "zcode.cn", "z.ai/api", "open.telemetry", "opentelemetry.io", "sentry.io", "posthog.com", "segment.io", "mixpanel.com", "amplitude.com", "google-analytics.com", "datadoghq.com", "statsigapi.net", "launchdarkly.com", "otlp/v1", "v1/traces", "v1/metrics"} {
		if bytes.Contains(lower, []byte(domain)) || strings.Contains(guidance, domain) {
			t.Errorf("unexpected domain or export: %s", domain)
		}
	}
	work, home := t.TempDir(), t.TempDir()
	writeFile(t, filepath.Join(work, "original.txt"), "before\r\n")
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count := n.Add(1)
		var body Object
		if e := json.NewDecoder(r.Body).Decode(&body); e != nil {
			t.Error(e)
			return
		}
		if body["model"] != "persist" || body["max_tokens"] != float64(32768) || r.Header.Get("Authorization") != "Bearer demo-placeholder" {
			t.Error("bad model, token limit or credential", body["model"], body["max_tokens"])
		}
		if count == 1 || count == 3 {
			fmt.Fprintln(w, `{"choices":[{"message":{"tool_calls":[{"id":"w","function":{"name":"Write","arguments":"{\"file_path\":\"original.txt\",\"content\":\"after\\n\"}"}}]}}]}`)
		} else if count == 5 {
			fmt.Fprintln(w, `{"choices":[{"message":{"tool_calls":[{"id":"g","function":{"name":"Grep","arguments":"{\"pattern\":\"before\"}"}}]}}]}`)
		} else {
			if count == 2 && !strings.Contains(encode(body), "denied in plan") {
				t.Error("plan permitted write")
			}
			if count == 6 && !strings.Contains(encode(body), "original.txt:1:before") {
				t.Error("search result absent")
			}
			fmt.Fprintln(w, `{"choices":[{"message":{"content":"ok demo-placeholder"}}]}`)
		}
	}))
	defer srv.Close()
	invoke := func(input string, argv ...string) string {
		t.Helper()
		c := exec.Command(exe, argv...)
		c.Dir = work
		for _, kv := range security.CommandEnv() {
			key, _, _ := strings.Cut(kv, "=")
			if !strings.HasPrefix(key, "ZCODE_") && !strings.HasPrefix(key, "OPENAI_") && !strings.HasPrefix(key, "ANTHROPIC_") {
				c.Env = append(c.Env, kv)
			}
		}
		c.Env = append(c.Env, "HOME="+home, "USERPROFILE="+home, "LOCALAPPDATA="+home, "ZCODE_HOME="+filepath.Join(home, ".slim-zcode"), "ZCODE_BASE_URL="+srv.URL)
		c.Stdin = strings.NewReader(input)
		out, err := c.CombinedOutput()
		if err != nil || bytes.Contains(out, []byte("demo-placeholder")) {
			t.Fatal(argv, string(out), err)
		}
		return strings.TrimSpace(string(out))
	}
	if got := invoke("", "--version"); got != "slim-zcode 4.2.0-slim.1" {
		t.Fatal(got)
	}
	invoke("demo-placeholder\n", "auth", "login", "--global")
	if !strings.Contains(invoke("", "auth", "status", "--global"), "stored=true") {
		t.Fatal("auth missing")
	}
	if runtime.GOOS != "windows" {
		for path, mode := range map[string]os.FileMode{".slim-zcode": 0700, ".slim-zcode/auth.json": 0600} {
			st, e := os.Stat(filepath.Join(home, path))
			if e != nil || st.Mode().Perm() != mode {
				t.Fatal(path, e)
			}
		}
	}
	invoke("/plan\n/model persist\n/status\n/help\n/cmd\n/skills\n/mcp\n/branches\n/compact\n/history\n/export\n/unknown\n/clear\nsessions list\n/exit\n")
	if n.Load() != 0 {
		t.Fatal("local commands hit model")
	}
	if got := invoke("", "resume", "--last", "/status"); !strings.Contains(got, "mode=plan") || !strings.Contains(got, "model=persist") {
		t.Fatal(got)
	}
	check := func(want string) {
		b, e := os.ReadFile(filepath.Join(work, "original.txt"))
		if e != nil || string(b) != want {
			t.Fatal(string(b), e)
		}
	}
	if got := invoke("", "-c", "-p", "try"); got != "ok [REDACTED]" {
		t.Fatal(got)
	}
	check("before\r\n")
	invoke("", "-c", "/mode accept-edits")
	if got := invoke("", "-c", "-p", "--output-format", "json", "do"); !json.Valid([]byte(got)) {
		t.Fatal(got)
	}
	check("after\r\n")
	invoke("", "-c", "/rewind 1")
	check("before\r\n")
	if got := invoke("", "-c", "-p", "--output-format", "stream-json", "search"); !strings.Contains(got, `"type":"tool_result"`) {
		t.Fatal(got)
	}
	if runtime.GOOS == "windows" && os.Getenv("ZCODE_CLONE_BIN") != "" {
		matches, _ := filepath.Glob(filepath.Join(home, "slim-zcode", "bin", "rg_embedded-*.exe"))
		if len(matches) != 1 {
			t.Fatal("verified overlay not used")
		}
	}
	branch := invoke("", "fork")
	if !strings.Contains(invoke("", "--resume", branch, "/status"), branch) {
		t.Fatal("fork")
	}
	invoke("", "auth", "logout", "--global")
	if !strings.Contains(invoke("", "auth", "status", "--global"), "stored=false") {
		t.Fatal("logout")
	}
}
func TestMCPHelper(t *testing.T) {
	if os.Getenv("MOCK_MCP") != "yes" {
		return
	}
	dec := json.NewDecoder(os.Stdin)
	initialized := false
	notify := false
	for {
		var req Object
		if dec.Decode(&req) != nil {
			os.Exit(0)
		}
		var result any
		switch req["method"] {
		case "initialize":
			initialized = true
			result = Object{"protocolVersion": "2025-03-26"}
		case "notifications/initialized":
			notify = initialized
			continue
		case "tools/list":
			if !notify {
				os.Exit(1)
			}
			result = Object{"tools": []Object{{"name": "test"}}}
		default:
			os.Exit(2)
		}
		fmt.Println(encode(Object{"jsonrpc": "2.0", "id": req["id"], "result": result}))
		if notify {
			os.Exit(0)
		}
	}
}
func TestMCPStdioReconnect(t *testing.T) {
	a := fixture(t)
	p, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	a.cfg.Servers = map[string]server{"mock": {Command: p, Args: []string{"-test.run=^TestMCPHelper$"}, Env: map[string]string{"MOCK_MCP": "yes"}}}
	for range 2 {
		v, e := a.mcp(t.Context(), call{Name: "list_mcp_tools"})
		if e != nil || !strings.Contains(v, "test") {
			t.Fatal(v, e)
		}
	}
}
func TestMCPHTTP(t *testing.T) {
	a := fixture(t)
	var init, lists, notify, calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req Object
		_ = json.NewDecoder(r.Body).Decode(&req)
		if !strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
			t.Error("accept")
		}
		if req["method"] != "initialize" && (r.Header.Get("Mcp-Session-Id") != fmt.Sprint(init.Load()) || r.Header.Get("MCP-Protocol-Version") != "2025-03-26") {
			t.Error("missing MCP headers")
		}
		result := Object{}
		switch req["method"] {
		case "initialize":
			w.Header().Set("Mcp-Session-Id", fmt.Sprint(init.Add(1)))
			result["protocolVersion"] = "2025-03-26"
		case "notifications/initialized":
			if req["id"] != nil {
				t.Error("notification id")
			}
			notify.Add(1)
			w.WriteHeader(202)
			return
		case "tools/list":
			if notify.Load() != init.Load() {
				t.Error("missing notification")
			}
			if lists.Add(1) == 1 {
				return
			}
			result["tools"] = []string{"demo"}
		case "tools/call":
			calls.Add(1)
			return
		case "resources/list", "resources/read":
			result["text"] = "resource"
		default:
			t.Error(req["method"])
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, encode(Object{"id": req["id"], "jsonrpc": "2.0", "result": result}))
	}))
	defer srv.Close()
	a.cfg.Servers = map[string]server{"demo": {URL: srv.URL}}
	for _, tool := range []string{"list_mcp_tools", "list_resources", "read_resource"} {
		if _, e := a.mcp(t.Context(), call{Name: tool}); e != nil {
			t.Fatal(tool, e)
		}
	}
	if init.Load() != 2 || notify.Load() != 2 || lists.Load() != 2 {
		t.Fatal("failed reconnect")
	}
	if _, e := a.mcp(t.Context(), call{Name: "call_mcp_tool"}); e == nil || calls.Load() != 1 {
		t.Fatal("ambiguous call replay")
	}
}
