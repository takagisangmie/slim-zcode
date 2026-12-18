package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"zcode/internal/provider"
	"zcode/internal/security"
	"zcode/internal/tools"
)

const version = "4.2.0-slim.1"
const modes = "default plan accept-edits dont-ask bypass"

type Object = map[string]any
type Config struct {
	Provider, Model, Mode string
	Base                  string `json:"base_url"`
	Max                   int    `json:"max_tokens"`
	Permissions           map[string]string
	AllowPrivate          bool `json:"allow_private"`
	Hooks                 map[string][]string
	Servers               map[string]server `json:"mcpServers"`
}
type options struct {
	security.Auth
	max                                    int
	mode, format, resume, appendix, config string
	print, global, last, rpc               bool
}
type app struct {
	cfg                 Config
	fs                  *tools.Tools
	session             *Session
	client              provider.Client
	dir, home, appendix string
	ask                 func(string) (string, error)
	emit                func(Object)
	approved            map[string]bool
	peers               map[string]*peer
	stream, child       bool
	usage               provider.Usage
}

func first(a ...string) string {
	for _, s := range a {
		if s != "" {
			return s
		}
	}
	return ""
}
func clip(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}
func plain(s string) string {
	return strings.Map(func(c rune) rune {
		if unicode.IsControl(c) && c != '\n' && c != '\t' {
			return -1
		}
		return c
	}, s)
}
func encode(v any) string { b, _ := json.Marshal(v); return string(b) }
func load(path string, v any) error {
	b, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		return e
	}
	return json.Unmarshal(b, v)
}
func parse(args []string) (options, []string, error) {
	var o options
	f := flag.NewFlagSet("slim-zcode", flag.ContinueOnError)
	f.Usage = func() {
		fmt.Fprintln(os.Stderr, "slim-zcode [options] [prompt | auth login/status/logout | sessions list | cron run | resume --last | fork [ID] | app-server --stdio]")
		f.PrintDefaults()
	}
	for _, s := range []string{"p", "print"} {
		f.BoolVar(&o.print, s, false, "single turn")
	}
	for _, s := range []string{"c", "continue", "last"} {
		f.BoolVar(&o.last, s, false, "continue latest session")
	}
	f.BoolVar(&o.global, "global", false, "user-wide credentials")
	f.BoolVar(&o.rpc, "stdio", false, "JSONL RPC")
	f.StringVar(&o.format, "output-format", "text", "text, json or stream-json")
	f.StringVar(&o.resume, "resume", "", "session ID or last")
	f.StringVar(&o.mode, "mode", "", modes)
	f.StringVar(&o.appendix, "append-system-prompt", "", "extra system instructions")
	f.StringVar(&o.config, "config", "", "trusted JSON config file")
	f.StringVar(&o.Provider, "provider", "", "openai, anthropic or responses")
	f.StringVar(&o.Base, "base-url", "", "API base URL")
	f.StringVar(&o.Model, "model", "", "model identifier")
	f.StringVar(&o.Key, "api-key", "", "API key (prefer environment)")
	f.IntVar(&o.max, "max-tokens", 0, "output token limit (default 32768)")
	if len(args) > 0 && args[len(args)-1] == "--resume" {
		args = append(args, "last")
	}
	var rest []string
	for len(args) > 0 {
		if args[0] == "--" {
			rest = append(rest, args[1:]...)
			break
		}
		if e := f.Parse(args); e != nil {
			return o, nil, e
		}
		args = f.Args()
		if len(args) == 0 {
			break
		}
		rest = append(rest, args[0])
		args = args[1:]
	}
	if !slices.Contains([]string{"text", "json", "stream-json"}, o.format) {
		return o, nil, errors.New("invalid output-format")
	}
	return o, rest, nil
}
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	e := run(ctx, os.Args[1:])
	stop()
	if e != nil && !errors.Is(e, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, plain(security.Redact(e.Error())))
		os.Exit(1)
	}
}
func run(ctx context.Context, args []string) error {
	if len(args) > 0 && (args[0] == "--version" || args[0] == "-v" || args[0] == "version") {
		fmt.Println("slim-zcode " + version)
		return nil
	}
	o, rest, e := parse(args)
	if e != nil {
		return e
	}
	root, e := os.Getwd()
	if e != nil {
		return e
	}
	root, e = filepath.EvalSymlinks(root)
	if e != nil {
		return e
	}
	home, e := os.UserHomeDir()
	if e != nil {
		return e
	}
	env := os.Getenv
	dir := first(env("ZCODE_HOME"), filepath.Join(home, ".slim-zcode"))
	a := &app{fs: &tools.Tools{Root: root}, home: home, dir: filepath.Join(dir, "sessions", tools.Hash([]byte(root))[:16]), appendix: o.appendix, approved: map[string]bool{}, peers: map[string]*peer{}, emit: func(Object) {}}
	defer a.close()
	if e = load(first(o.config, env("ZCODE_CONFIG"), filepath.Join(dir, "config.json")), &a.cfg); e != nil {
		return e
	}
	a.fs.AllowPrivate = a.cfg.AllowPrivate
	global := filepath.Join(dir, "auth.json")
	local := filepath.Join(dir, "workspaces", tools.Hash([]byte(root))[:16], "auth.json")
	authPath := local
	if o.global {
		authPath = global
	}
	var saved security.Auth
	if e = load(authPath, &saved); e != nil {
		return e
	}
	if saved.Key == "" && !o.global && !(len(rest) > 1 && rest[0] == "auth" && rest[1] != "status") {
		if e = load(global, &saved); e != nil {
			return e
		}
	}
	r := bufio.NewReader(os.Stdin)
	interactive := !o.print && !o.rpc && o.format == "text"
	prompt := func(q string) (string, error) {
		fmt.Fprint(os.Stderr, plain(security.Redact(q))+" ")
		s, err := r.ReadString('\n')
		if len(s) > 0 {
			err = nil
		}
		return strings.TrimSpace(s), err
	}
	if interactive {
		a.ask = prompt
	}
	kind := first(o.Provider, env("ZCODE_PROVIDER"), a.cfg.Provider, saved.Provider)
	if kind == "" && env("ANTHROPIC_API_KEY") != "" && env("OPENAI_API_KEY") == "" {
		kind = "anthropic"
	}
	kind = first(kind, "openai")
	if saved.Provider != kind {
		saved = security.Auth{}
	}
	family, model := "OPENAI", "gpt-4o-mini"
	if kind == "anthropic" {
		family, model = "ANTHROPIC", "claude-sonnet-4-5"
	} else if kind != "openai" && kind != "responses" {
		return errors.New("invalid provider")
	}
	key := first(o.Key, env("ZCODE_API_KEY"), env(family+"_API_KEY"))
	base := first(o.Base, env("ZCODE_BASE_URL"), env(family+"_BASE_URL"), a.cfg.Base, saved.Base)
	if base == "" && (env(family+"_API_KEY") != "" || (len(rest) > 1 && rest[0] == "auth" && rest[1] == "login" && env("ZCODE_API_KEY") == "")) {
		if family == "ANTHROPIC" {
			base = "https://api.anthropic.com"
		} else {
			base = "https://api.openai.com"
		}
	}
	explicitModel := first(o.Model, env("ZCODE_MODEL"), env(family+"_MODEL"))
	model = first(explicitModel, a.cfg.Model, saved.Model, model)
	if base == saved.Base || saved.Base == "" {
		key = first(key, saved.Key)
	}
	for _, line := range os.Environ() {
		name, val, _ := strings.Cut(line, "=")
		if security.Sensitive(name) && len(val) >= 8 {
			security.Register(val)
		}
	}
	security.Register(key, saved.Key)
	if len(rest) > 0 && rest[0] == "auth" {
		if len(rest) != 2 {
			return errors.New("auth login/status/logout [--global]")
		}
		switch rest[1] {
		case "login":
			if o.Key == "" && env("ZCODE_API_KEY") == "" && env(family+"_API_KEY") == "" {
				key, e = security.ReadKey(prompt)
				if e != nil {
					return e
				}
			}
			e = security.SaveAuth(authPath, security.Auth{Provider: kind, Base: base, Key: key, Model: model})
			if e == nil {
				fmt.Println("Credentials saved")
			}
			return e
		case "logout":
			e = os.Remove(authPath)
			if os.IsNotExist(e) {
				return nil
			}
			return e
		case "status":
			fmt.Printf("provider=%s stored=%t configured=%t\n", kind, saved.Key != "", key != "")
			return nil
		default:
			return errors.New("unknown auth action")
		}
	}
	if o.max == 0 {
		v := first(env("ZCODE_MAX_TOKENS"), strconv.Itoa(a.cfg.Max))
		if v == "0" && env("ZCODE_MAX_TOKENS") == "" {
			v = "32768"
		}
		o.max, e = strconv.Atoi(v)
	}
	if e != nil || o.max <= 0 {
		return errors.New("invalid max tokens")
	}
	a.client = provider.Client{Provider: kind, BaseURL: base, Key: key, MaxTokens: o.max}
	if len(rest) > 0 {
		switch rest[0] {
		case "app-server", "zcode-protocol-v4", "rpc":
			o.rpc = true
			a.ask = nil
			rest = nil
		case "resume", "fork":
			if !o.last && o.resume == "" {
				if len(rest) > 1 {
					o.resume = rest[1]
					rest = append(rest[:1], rest[2:]...)
				} else {
					o.last = true
				}
			}
			if rest[0] == "resume" {
				rest = rest[1:]
			}
		}
	}
	a.session = &Session{ID: rand.Text(), Mode: first(a.cfg.Mode, "default"), Model: model}
	cronRun := strings.Join(rest, " ") == "cron run"
	if cronRun || o.last || o.resume != "" {
		if e = a.restore(first(o.resume, "last")); e != nil {
			return e
		}
		a.session.Model = first(o.Model, a.session.Model, model)
	}
	a.session.Mode = first(o.mode, a.session.Mode)
	if !slices.Contains(strings.Fields(modes), a.session.Mode) {
		return errors.New("invalid mode")
	}
	if cronRun {
		return a.cron(ctx)
	}
	if o.rpc {
		return a.rpc(ctx, r, os.Stdout)
	}
	if interactive && len(rest) == 0 {
		if info, e := os.Stdin.Stat(); e == nil && info.Mode()&os.ModeCharDevice != 0 {
			fmt.Fprintf(os.Stderr, "slim-zcode %s  ·  %s  ·  %s  ·  /help\n", version, plain(security.Redact(a.session.Model)), a.session.Mode)
		}
		a.emit = func(o Object) {
			switch o["type"] {
			case "tool_result":
				fmt.Fprintln(os.Stderr, "·", plain(security.Redact(str(o, "name"))))
			case "warning":
				fmt.Fprintln(os.Stderr, plain(str(o, "message")))
			}
		}
	}
	if o.format == "stream-json" {
		a.emit = func(obj Object) { fmt.Println(encode(obj)) }
	}
	do := func(s string) error {
		a.usage = provider.Usage{}
		a.stream = o.format == "stream-json"
		res, err := a.input(ctx, s)
		res = security.Redact(res)
		if o.format == "text" {
			if res != "" {
				fmt.Println(plain(res))
			}
		} else {
			result := Object{"type": "result", "result": res, "session_id": a.session.ID, "model": a.session.Model, "usage": a.usage, "is_error": err != nil}
			if err != nil {
				result["error"] = security.Redact(err.Error())
			}
			fmt.Println(encode(result))
		}
		return err
	}
	if len(rest) > 0 {
		return do(strings.Join(rest, " "))
	}
	if o.print {
		b, err := io.ReadAll(r)
		if err != nil {
			return err
		}
		return do(strings.TrimSpace(string(b)))
	}
	read := promptReader(r, a.fs, func(q string) (string, error) { return readPrompt(r, io.Discard, a.fs) }, o.format != "text")
	for {
		a.fs.History = a.session.History
		line, err := read("slim-zcode>")
		if err == io.EOF || line == "/exit" {
			return nil
		}
		if err != nil {
			return err
		}
		if line != "" {
			if err = do(line); err != nil {
				fmt.Fprintln(os.Stderr, plain(security.Redact(err.Error())))
			}
		}
	}
}
