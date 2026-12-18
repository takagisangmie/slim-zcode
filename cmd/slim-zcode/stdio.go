package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"zcode/internal/tools"
)

const maxFrame = 4 << 20
const rpcTimeout = 30 * time.Second

type rpcFailure struct{ error }
type stdioPeer struct {
	offline bool
	proc    *tools.PipeProcess
	reader  *bufio.Reader
	framed  bool
	next    int
}

func (p *stdioPeer) line(limit int) (string, error) {
	var b strings.Builder
	for {
		part, err := p.reader.ReadSlice('\n')
		if b.Len()+len(part) > limit {
			return "", fmt.Errorf("MCP frame too large")
		}
		b.Write(part)
		if !errors.Is(err, bufio.ErrBufferFull) {
			return strings.TrimSpace(b.String()), err
		}
	}
}
func (p *stdioPeer) read() ([]byte, error) {
	for {
		line, err := p.line(maxFrame)
		if err != nil {
			return nil, err
		}
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "{") {
			return []byte(line), nil
		}
		n := -1
		for count := 0; line != ""; count++ {
			k, v, ok := strings.Cut(line, ":")
			if !ok || count >= 16 {
				return nil, fmt.Errorf("bad MCP frame header")
			}
			if strings.EqualFold(k, "Content-Length") {
				n, err = strconv.Atoi(strings.TrimSpace(v))
				if err != nil || n < 1 || n > maxFrame {
					return nil, fmt.Errorf("invalid MCP content length")
				}
			}
			line, err = p.line(8192)
			if err != nil {
				return nil, err
			}
		}
		if n < 1 {
			return nil, fmt.Errorf("missing MCP length")
		}
		p.framed = true
		body := make([]byte, n)
		_, err = io.ReadFull(p.reader, body)
		return body, err
	}
}
func (p *stdioPeer) exchange(method string, params Object) (json.RawMessage, error) {
	req := Object{"jsonrpc": "2.0", "method": method, "params": params}
	notify := method == "notifications/initialized"
	if !notify {
		p.next++
		req["id"] = p.next
	}
	body, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	if p.framed {
		body = append([]byte(fmt.Sprintf("Content-Length: %d\r\n\r\n", len(body))), body...)
	} else {
		body = append(body, '\n')
	}
	if _, err = p.proc.In.Write(body); err != nil || notify {
		return nil, err
	}
	for {
		frame, err := p.read()
		if err != nil {
			return nil, err
		}
		var msg struct {
			ID, Result, Error json.RawMessage
			Method            string
		}
		if err = json.Unmarshal(frame, &msg); err != nil {
			return nil, err
		}
		if msg.Method != "" || len(msg.ID) == 0 {
			continue
		}
		if string(msg.ID) != strconv.Itoa(p.next) {
			return nil, fmt.Errorf("unexpected MCP response id")
		}
		if len(msg.Error) > 0 && string(msg.Error) != "null" {
			return nil, rpcFailure{fmt.Errorf("MCP %s failed: %s", method, clip(string(msg.Error), 1000))}
		}
		if len(msg.Result) == 0 {
			return nil, fmt.Errorf("missing MCP result")
		}
		return msg.Result, nil
	}
}
func (p *stdioPeer) disconnected() bool {
	if !p.offline && p.proc.Exited() {
		p.offline = true
		p.proc.Close()
	}
	return p.offline
}
func (p *stdioPeer) rpc(ctx context.Context, method string, params Object) (json.RawMessage, error) {
	if p.disconnected() {
		return nil, fmt.Errorf("MCP offline until next turn. No replay performed.")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, rpcTimeout)
	defer cancel()
	type result struct {
		data json.RawMessage
		err  error
	}
	ch := make(chan result, 1)
	go func() { data, e := p.exchange(method, params); ch <- result{data, e} }()
	select {
	case r := <-ch:
		var failure rpcFailure
		if r.err != nil && !errors.As(r.err, &failure) {
			p.offline = true
			p.proc.Close()
			return nil, fmt.Errorf("MCP offline until next turn. Outcome unknown, do not replay: %w", r.err)
		}
		return r.data, r.err
	case <-ctx.Done():
		p.offline = true
		p.proc.Close()
		<-ch
		return nil, ctx.Err()
	}
}
