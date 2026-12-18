package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"zcode/internal/security"
)

const protocol = "zcode-protocol-v4"

func (a *app) rpc(ctx context.Context, r io.Reader, w io.Writer) error {
	scan := bufio.NewScanner(r)
	scan.Buffer(nil, maxFrame)
	for scan.Scan() {
		var req Object
		err := json.Unmarshal(scan.Bytes(), &req)
		id := req["id"]
		if id == nil {
			id = req["requestId"]
		}
		send := func(kind string, payload Object) {
			payload["protocol"] = protocol
			payload["type"] = kind
			payload["id"] = id
			payload["sessionId"] = a.session.ID
			fmt.Fprintln(w, encode(payload))
		}
		if err != nil || req == nil {
			send("error", Object{"error": "invalid JSON request"})
			continue
		}
		method := first(str(req, "method"), str(req, "type"))
		params, _ := req["params"].(Object)
		if params == nil {
			params = req
		}
		switch method {
		case "model/list":
			send("ack", Object{})
			send("result", Object{"models": []string{a.session.Model}})
			continue
		case "thread/list", "session/list":
			send("ack", Object{})
			send("result", Object{"sessions": a.list()})
			continue
		case "thread/resume", "session/resume", "thread/fork", "session/fork":
			target := first(str(params, "sessionId"), str(params, "threadId"))
			if target != "" || method == "thread/resume" || method == "session/resume" {
				if e := a.restore(first(target, "last")); e != nil {
					send("error", Object{"error": e.Error()})
					continue
				}
			}
			if method == "thread/fork" || method == "session/fork" {
				if _, _, e := a.local("/fork"); e != nil {
					send("error", Object{"error": e.Error()})
					continue
				}
			}
			fallthrough
		case "snapshot", "subscribe", "session/subscribe", "initialize", "resync":
			send("ack", Object{"methods": []string{"subscribe", "snapshot", "prompt", "session/list", "session/resume", "session/fork", "model/list"}})
			send("snapshot", Object{"mode": a.session.Mode, "model": a.session.Model, "messages": a.session.Messages})
			continue
		case "prompt", "turn/start", "message", "send", "input", "session/prompt":
		default:
			send("error", Object{"error": "unknown method"})
			continue
		}
		if id == nil {
			send("error", Object{"error": "id required"})
			continue
		}
		s := a.session
		if s.Seen == nil {
			s.Seen = map[string]string{}
		}
		key := fmt.Sprint(id)
		retry := req["retryOf"]
		if retry == nil {
			retry = params["retryOf"]
		}
		original := key
		if retry != nil {
			original = fmt.Sprint(retry)
		}
		if old, ok := s.Seen[original]; ok {
			if prior, exists := s.Seen[key]; exists && prior != old {
				send("error", Object{"error": "conflicting request id"})
				continue
			}
			s.Seen[key] = old
			if e := a.save(); e != nil {
				return e
			}
			send("ack", Object{"duplicate": true, "retryOf": original})
			if old == "" {
				send("error", Object{"error": "outcome unknown, request already accepted"})
			} else {
				send("result", Object{"result": json.RawMessage(old)})
			}
			continue
		}
		if retry != nil || s.Seen[key] != "" {
			send("error", Object{"error": "unknown retryOf or conflicting id"})
			continue
		}
		s.Seen[key] = ""
		if e := a.save(); e != nil {
			return e
		}
		send("ack", Object{"duplicate": false})
		text, e := a.input(ctx, first(str(params, "prompt"), str(params, "text"), str(params, "message"), str(params, "input")))
		outcome := Object{"text": security.Redact(text)}
		if e != nil {
			outcome["error"] = security.Redact(e.Error())
		}
		s.Seen[key] = encode(outcome)
		if e = a.save(); e != nil {
			return e
		}
		send("result", Object{"result": outcome})
	}
	return scan.Err()
}
