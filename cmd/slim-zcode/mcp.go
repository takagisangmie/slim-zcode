package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"zcode/internal/security"
	"zcode/internal/tools"
)

type server struct {
	Command, URL string
	Args         []string
	Headers, Env map[string]string
}
type peer struct {
	stdio        *stdioPeer
	server       server
	id, protocol string
	sequence     int
}

func (p *peer) close() {
	if p.stdio != nil {
		p.stdio.proc.Close()
	}
}
func (a *app) close() {
	for _, p := range a.peers {
		p.close()
	}
}
func (p *peer) request(ctx context.Context, method string, params Object) (json.RawMessage, error) {
	if p.stdio != nil {
		return p.stdio.rpc(ctx, method, params)
	}
	notify := method == "notifications/initialized"
	msg := Object{"jsonrpc": "2.0", "method": method, "params": params}
	if !notify {
		p.sequence++
		msg["id"] = p.sequence
	}
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, p.server.URL, strings.NewReader(encode(msg)))
	if e != nil {
		return nil, e
	}
	for k, v := range p.server.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if p.id != "" {
		req.Header.Set("Mcp-Session-Id", p.id)
	}
	if p.protocol != "" {
		req.Header.Set("MCP-Protocol-Version", p.protocol)
	}
	c := http.Client{Timeout: rpcTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := c.Do(req)
	if e != nil {
		return nil, e
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("MCP HTTP %d", res.StatusCode)
	}
	if method == "initialize" {
		p.id = res.Header.Get("Mcp-Session-Id")
	}
	if notify {
		return nil, nil
	}
	body := io.LimitReader(res.Body, maxFrame)
	var rpc struct {
		ID, Result, Error json.RawMessage
		JSONRPC           string
	}
	if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		sc := bufio.NewScanner(body)
		sc.Buffer(nil, maxFrame)
		for sc.Scan() {
			if data, ok := strings.CutPrefix(sc.Text(), "data:"); ok {
				if e = json.Unmarshal([]byte(data), &rpc); e != nil {
					return nil, e
				}
				if len(rpc.ID) > 0 {
					break
				}
			}
		}
		if e = sc.Err(); e != nil {
			return nil, e
		}
		if len(rpc.ID) == 0 {
			return nil, io.EOF
		}
	} else if e = json.NewDecoder(body).Decode(&rpc); e != nil {
		return nil, e
	}
	if string(rpc.ID) != strconv.Itoa(p.sequence) || rpc.JSONRPC != "2.0" {
		return nil, errors.New("invalid MCP response id/version")
	}
	if len(rpc.Error) > 0 && string(rpc.Error) != "null" {
		return nil, rpcFailure{fmt.Errorf("MCP: %s", rpc.Error)}
	}
	if len(rpc.Result) == 0 {
		return nil, errors.New("missing MCP result")
	}
	return rpc.Result, nil
}
func (a *app) connect(ctx context.Context, name string) (*peer, error) {
	if p := a.peers[name]; p != nil && (p.stdio == nil || !p.stdio.disconnected()) {
		return p, nil
	}
	cfg, ok := a.cfg.Servers[name]
	if !ok {
		return nil, errors.New("unknown MCP server")
	}
	p := &peer{server: cfg}
	for _, m := range []map[string]string{cfg.Headers, cfg.Env} {
		for k, v := range m {
			if security.Sensitive(k) {
				security.Register(v, strings.TrimPrefix(v, "Bearer "))
			}
		}
	}
	if cfg.URL == "" {
		proc, e := tools.StartPipe(a.fs.Root, cfg.Command, cfg.Args, cfg.Env)
		if e != nil {
			return nil, e
		}
		p.stdio = &stdioPeer{proc: proc, reader: bufio.NewReader(proc.Out)}
	}
	const protocol = "2025-03-26"
	data, e := p.request(ctx, "initialize", Object{"protocolVersion": protocol, "capabilities": Object{}, "clientInfo": Object{"name": "slim-zcode", "version": version}})
	if e != nil {
		p.close()
		return nil, e
	}
	var hello struct{ ProtocolVersion string }
	if json.Unmarshal(data, &hello) != nil {
		p.close()
		return nil, errors.New("invalid MCP handshake")
	}
	p.protocol = first(hello.ProtocolVersion, protocol)
	if _, e = p.request(ctx, "notifications/initialized", Object{}); e != nil {
		p.close()
		return nil, e
	}
	a.peers[name] = p
	return p, nil
}
func (a *app) mcp(ctx context.Context, b call) (string, error) {
	name := str(b.Input, "server")
	if name == "" && len(a.cfg.Servers) == 1 {
		name = names(a.cfg.Servers)[0]
	}
	method := map[string]string{"list_mcp_tools": "tools/list", "call_mcp_tool": "tools/call", "list_resources": "resources/list", "read_resource": "resources/read"}[b.Name]
	params := Object{}
	switch method {
	case "tools/call":
		params = Object{"name": str(b.Input, "name"), "arguments": b.Input["arguments"]}
	case "resources/read":
		params["uri"] = str(b.Input, "uri")
	}
	for attempt := 0; ; attempt++ {
		p, e := a.connect(ctx, name)
		if e != nil {
			return "", e
		}
		data, e := p.request(ctx, method, params)
		if e == nil {
			return string(data), nil
		}
		var failure rpcFailure
		if errors.As(e, &failure) {
			return "", e
		}
		p.close()
		delete(a.peers, name)
		// Never replay a side-effecting request after an ambiguous disconnect.
		if attempt > 0 || method == "tools/call" || ctx.Err() != nil {
			return "", e
		}
	}
}
