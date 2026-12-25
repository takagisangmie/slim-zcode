"""Offline packaged SEA image regression. Optional argv[2] is a .11 legacy seed EXE.
Uses only temporary homes and a headless ConPTY. No desktop or user database access.
"""
import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("console", Path(__file__).with_name("verify-windows-console.py"))
console = importlib.util.module_from_spec(spec)
spec.loader.exec_module(console)
exe = str(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "bin/slim-zcode.exe")
old = str(Path(sys.argv[2]).resolve()) if len(sys.argv) > 2 else None
deepseek = "deepseek/deepseek-v4.1-flash"
error = b'{"type":"error","error":{"type":"invalid_request_error","message":"The provider rejected this request (type: invalid_request_error)."}}'
scratch = Path(tempfile.mkdtemp(prefix="media-", dir=root / "bin"))
work = scratch / "work"
(work / ".git").mkdir(parents=True)
png = work / "screenshot.png"
png.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
requests = []
mode = "reject"


def images(value):
    if isinstance(value, list):
        return sum(map(images, value))
    if isinstance(value, dict):
        return int(value.get("type") == "image") + sum(map(images, value.values()))
    return 0


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        req = json.loads(raw)
        last = str(req["messages"][-1]["content"])
        count = images(req["messages"])
        sid = self.headers["x-session-id"]
        reject = mode == "always" or (count and mode != "accept")
        status = (422 if mode == "unprocessable" else 400) if reject else 200
        requests.append((sid, count, raw, req))
        print(mode, req["model"], sid, "images", count, "status", status,
              "last", last[:106], flush=True)
        if reject:
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(error)
            return
        self.send_response(200)
        streaming = req.get("stream")
        self.send_header("content-type", "text/event-stream" if streaming else "application/json")
        self.end_headers()
        usage = dict(input_tokens=10500, output_tokens=10)
        message = dict(id="msg_test", type="message", role="assistant", model=req["model"],
                       content=[], stop_reason=None, usage=usage)
        if not streaming:
            message.update(content=[dict(type="text", text="MEDIA_TITLE")], stop_reason="end_turn")
            self.wfile.write(json.dumps(message).encode())
            return

        def send(kind, **kwargs):
            self.wfile.write(("event: " + kind + "\ndata: " + json.dumps(dict(type=kind, **kwargs)) + "\n\n").encode())
        tool = "READ_PNG" in last and "tool_result" not in last and "<summary>" not in last
        send("message_start", message=message)
        if tool:
            block = dict(type="tool_use", name="Read", input={}, id="call_" + str(len(requests)))
            delta = dict(type="input_json_delta", partial_json=json.dumps(dict(file_path=str(png))))
        else:
            block = dict(type="text", text="")
            delta = dict(type="text_delta", text="VERIFY_SECOND" if "NEXT_TURN" in last else "MEDIA_OK")
        send("content_block_start", index=0, content_block=block)
        send("content_block_delta", index=0, delta=delta)
        send("content_block_stop", index=0)
        send("message_delta", delta=dict(stop_reason="tool_use" if tool else "end_turn", stop_sequence=None), usage=usage)
        send("message_stop")


server = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()
env = {k: v for k, v in os.environ.items() if k.upper() in {
    "PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "PROGRAMFILES", "OS", "PROCESSOR_ARCHITECTURE"}}
for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"):
    env[k] = str(scratch)
env.update(ZCODE_PROVIDER="anthropic", ZCODE_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",
           ZCODE_API_KEY="local-only", NO_PROXY="127.0.0.1,localhost", QA_STATE=str(scratch / "host.log"))
if os.getenv("WT_SESSION") == "test":
    env["WT_SESSION"] = "test"


def run(model, prompt="READ_PNG", *, override=None, binary=exe, resume=None, policy="reject", failure=False, attach=False):
    global mode
    mode = policy
    requests.clear()
    args = [binary, "-p", prompt]
    if attach:
        args.extend(["--attach", str(png)])
    if resume:
        args.extend(["--resume", "sess_" + resume])
    child = dict(env, ZCODE_MODEL=model)
    if override is not None:
        child["ZCODE_SUPPORTS_IMAGE"] = override
    result = sp.run(args, cwd=work, env=child, capture_output=True, timeout=180, creationflags=sp.CREATE_NO_WINDOW)
    if failure:
        assert result.returncode != 0, result.stdout
        if override == "invalid":
            assert b"ZCODE_SUPPORTS_IMAGE" in result.stderr + result.stdout, result.stderr[-360:]
    else:
        assert result.returncode == 0 and b"MEDIA_OK" in result.stdout, (result.stdout, result.stderr[-900:])
    assert len({r[0] for r in requests}) <= 1
    return list(requests)


def interact(model, resume=None):
    global mode
    mode = "reject"
    requests.clear()
    args = [exe] + (["--resume", "sess_" + resume] if resume else [])
    c = console.Console(args, dict(env, ZCODE_MODEL=model), work)
    try:
        c.expect("MCP servers configured", timeout=90)
        if not resume:
            c.enter("READ_PNG", "MEDIA_OK")
        c.enter("NEXT_TURN", "VERIFY_SECOND")
        if resume:
            assert requests[0][0] == resume and b"does not support image input" in requests[0][2]
        c.enter("/compact", "Compacted")
        c.enter("/exit")
        assert c.wait(lambda: not c.alive(), 45)
        assert json.loads(c.state.read_text().splitlines()[-1]) == {"exit": 0, "attached": 1}
    finally:
        c.close()
    turns = [r for r in requests if r[3].get("stream")]
    assert len({r[0] for r in turns}) == 1 and (not resume or turns[0][0] == resume)
    assert [r[1] for r in turns] == ([0, 0] if resume else [0, 1, 0, 0, 0])
    assert b"<summary>" in turns[-1][2]
    notice = b"does not support image input" if resume else b"provider rejected image input"
    assert all(notice in r[2] for r in turns[-2:]), [r[2][-700:] for r in turns[-2:]]


try:
    seed = run(deepseek, binary=old or exe, override=None if old else "true", policy="accept")
    assert [r[1] for r in seed] == [0, 1]
    assert b'"tool_result"' in seed[-1][2]
    sid = seed[0][0]
    proactive = run(deepseek)
    assert [r[1] for r in proactive] == [0, 0]
    assert all(s in proactive[-1][2] for s in (b"screenshot.png", b"image/png", b"does not support image input"))
    if old:
        assert seed[0][2] == proactive[0][2], "plain request bytes changed"
    print("PASS proactive Read, one tool continuation, text bytes checked:", bool(old))
    resumed = run(deepseek, "resume", resume=sid)
    assert len(resumed) == 1 and resumed[0][1] == 0 and b"does not support image input" in resumed[0][2]
    # Re-open the same stored history with vision to prove the image wasn't removed.
    vision = run(deepseek, "vision", resume=sid, override="true", policy="accept")
    assert vision[0][1] == 1
    assert [r[1] for r in run("claude-sonnet-4-6", override="false")] == [0, 0]
    user = run(deepseek, "inspect", override="true", policy="accept", attach=True)
    assert [r[1] for r in user] == [1], str(user[0][3]["messages"])[-600:]
    projected = run(deepseek, "resume attachment", resume=user[0][0])
    assert [r[1] for r in projected] == [0] and b"does not support image input" in projected[0][2]
    failed = run("custom/failed", "inspect", policy="always", failure=True, attach=True)
    assert [r[1] for r in failed] == [1, 0]
    print("PASS persisted user image and failed retry stops after two requests")
    interact(deepseek, sid)
    print("PASS persisted Read, resume, override both ways and compaction")
    interact("stealth/text-only-probe")
    print("PASS media 400, one retry, next user turn and compaction without another 400")
    assert len(run("custom/plain", "hello", policy="always", failure=True)) == 1
    print("PASS plain 400 failed without retry")
    assert [r[1] for r in run("stealth/text-only-probe", policy="unprocessable")] == [0, 1, 0]
    for model in ["deepseek-reasoner", "deepseek-chat"]:
        assert [r[1] for r in run(model)] == [0, 0]
    for model in ["deepseek-vl2", "claude-sonnet-4-6", "gpt-5.4"]:
        assert [r[1] for r in run(model, policy="accept")] == [0, 1]
    assert not run(deepseek, override="invalid", failure=True)
    print("PASS fresh-process 422 recovery, model capability matrix and invalid override")
finally:
    server.shutdown()
    server.server_close()
    shutil.rmtree("\\\\?\\" + str(scratch.resolve()))
