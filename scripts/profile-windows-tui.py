"""Profile a Windows SEA in its own CP936 ConPTY. Requires Python 3.11+, psutil and Git.
Only the temporary, isolated extraction is instrumented; the executable is unchanged.
Use keys-first to isolate keystrokes from a burst of synthetic mouse records.
Optional A/B switches are static, nomove, alt, fps60, max60 and max120.
Use window [baseline|unwindowed] for the 250-message /resume fixture.
Use wheel to profile a long transcript. Optional switches are max30, max60, max120 and alt.
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import psutil

spec = importlib.util.spec_from_file_location("console", Path(__file__).with_name("verify-windows-console.py"))
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
exe = str(Path(sys.argv[1]).resolve())
root = q.root
scratch = Path(tempfile.mkdtemp(dir=root / "bin", prefix="profile-"))
work = scratch / "work"
work.mkdir()
print("Profile", exe, scratch, flush=True)
chunks = [("### Section %d\n\n" % i + "A short paragraph, **bold** text, 中文测试 and a link.\n\n"
           + "\x60\x60\x60ts\nconst value = %d;\nconsole.log(value);\n\x60\x60\x60\n\n" % i) for i in range(26)]
body = "".join(chunks)
parts = [body[len(body)*i//240:len(body)*(i+1)//240] for i in range(240)]
parts[-1] += "PROFILE_DONE"
sent = []
session_ids = []


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        sent.append(req["messages"][-1]["content"])
        session_ids.append(self.headers["x-session-id"])
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()

        def send(kind, **kwargs):
            data = json.dumps({"type": kind, **kwargs}, ensure_ascii=False)
            self.wfile.write(("event: " + kind + "\ndata: " + data + "\n\n").encode())
            self.wfile.flush()

        send("message_start", message=dict(id="msg_1", type="message", role="assistant",
            model=req["model"], content=[], stop_reason=None, usage=dict(input_tokens=11000, output_tokens=0)))
        send("content_block_start", index=0, content_block=dict(type="text", text=""))
        for part in parts:
            send("content_block_delta", index=0, delta=dict(type="text_delta", text=part))
            time.sleep(.008)
        send("content_block_stop", index=0)
        send("message_delta", delta=dict(stop_reason="end_turn", stop_sequence=None), usage=dict(output_tokens=1500))
        send("message_stop")


server = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()
keep = {"PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "PROGRAMFILES",
        "PROGRAMFILES(X86)", "OS", "PROCESSOR_ARCHITECTURE"}
env = {k: v for k, v in os.environ.items() if k.upper() in keep}
if os.environ.get("WT_SESSION") == "test":
    env["WT_SESSION"] = "test"
for k in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"):
    env[k] = str(scratch)
env.update(ZCODE_PROVIDER="anthropic", ZCODE_MODEL="claude-sonnet-4-6", ZCODE_API_KEY="local-only",
           ZCODE_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1", NO_PROXY="127.0.0.1,localhost",
           QA_STATE=str(scratch / "state"), QA_PROFILE=str(scratch / "metrics"))
subprocess.run(["git", "init", "-q"], cwd=work, env=env, check=True)


def start():
    now = time.perf_counter()
    c = q.Console([exe], env, work)
    if not c.wait(lambda: (env.get("QA_WIDTH") == "112" and b"claude-sonnet" in c.data) or
                  b"MCP servers configured" in c.data or
                  "MCP servers configured" in q.text(c.data), 180):
        c.close()
        raise RuntimeError(q.text(c.data)[-500:])
    print("Ready ms", round((time.perf_counter() - now)*1000), flush=True)
    time.sleep(1)
    return c


def stop(c):
    c.enter("/exit")
    assert c.wait(lambda: not c.alive(), 20), "exit timeout"
    print("exit", Path(env["QA_STATE"]).read_text().splitlines()[-2:], flush=True)
    c.close()


def instrument():
    modules = next((scratch / "zcode/Cache/sea-assets").glob("*/*/*/node_modules"))
    core = next(p for p in (modules / "@mbears/opentui-core").glob("index-*.js")
                if "const overallFrameTime =" in p.read_text(encoding="utf8"))
    js = core.read_text(encoding="utf8")
    # conhost may consume mouse sequences as Win32 records before libuv reads
    # them. Inject a repeatable SGR workload at the OpenTUI parser boundary.
    js = js.replace("this.stdinParser.push(data);", r"""
      const wire = data.toString().replace(/\ue000/g, () => '\x1b[<35;'+(2+(qaMove++%70))+';15M')
        .replace(/\ue001/g,'\x1b[<64;18;15M').replace(/\ue002/g,'\x1b[<65;18;15M')
        .replace(/\ue003/g,'\x1b[<0;4;10M\x1b[<32;14;10M\x1b[<0;14;10m');
      this.stdinParser.push(Buffer.from(wire));
    """)
    js = js.replace("this.renderNative();", "const qaNative = performance.now(); this.renderNative();")
    js = js.replace("const overallFrameTime = performance.now() - overallStart;",
                    "const overallFrameTime = performance.now() - overallStart; globalThis.qaPush('frame',overallFrameTime,performance.now()-qaNative);")
    js = js.replace("this.lib.enableMouse(this.rendererPtr, this.enableMouseMovement);",
                    "globalThis.qaPush('mouseTracking',this.enableMouseMovement); this.lib.enableMouse(this.rendererPtr, this.enableMouseMovement);")
    js = js.replace("processSingleMouseEvent(mouseEvent) {", "processSingleMouseEvent(mouseEvent) { globalThis.qaPush('mouse',mouseEvent.type);")
    js = js.replace("this.currentSelection = new Selection(", "globalThis.qaPush('selection'); this.currentSelection = new Selection(")
    js = js.replace("this.lib.destroyRenderer(this.rendererPtr);", "this.lib.destroyRenderer(this.rendererPtr); qaDump();")
    core.write_text("""
import {writeFileSync as qaWrite} from 'node:fs';
const qaData=[];
let qaMove=0;
globalThis.qaPush=(...args)=>qaData.push([Date.now(),...args]);
let qaLast=performance.now();
setInterval(()=>{const now=performance.now();globalThis.qaPush('loop',Math.max(0,now-qaLast-10));qaLast=now},10).unref();
function qaDump(){qaWrite(process.env.QA_PROFILE,JSON.stringify(qaData))}
process.once('exit',qaDump);
""" + js, encoding="utf8")
    tui = modules / "@zcode/tui/dist/index.js"
    js = tui.read_text(encoding="utf8")
    for name in ("MessageRow", "MarkdownText", "TuiApp", "ShimmerText", "ContentPane", "applyModelStreamingEvent"):
        pattern = r"(function " + name + r"\([^{;]*(?:\{[^;]*?\})?\) \{)"
        js = re.sub(pattern, r"\1 globalThis.qaPush('" + name + "');", js)
    if "static" in sys.argv:
        js = js.replace("animateEmptyLogo: !props.options.noColor", "animateEmptyLogo: false")
    if "nomove" in sys.argv:
        js = js.replace("enableMouseMovement: true", "enableMouseMovement: false")
    if "alt" in sys.argv:
        env["OTUI_USE_ALTERNATE_SCREEN"] = "true"
    if "fps60" in sys.argv:
        js = js.replace("targetFps: 30", "targetFps: 60")
    for limit in (60, 120):
        if f"max{limit}" in sys.argv:
            js = js.replace('maxFps: process.platform === "win32" ? 120 : 60,', "")
            js = js.replace("targetFps: 30", f"maxFps: {limit}, targetFps: 30")
    # A drag in the synthetic workspace must not overwrite the user's clipboard.
    js = js.replace("props.copyCurrentSelection();", "globalThis.qaPush('copy');")
    tui.write_text(js, encoding="utf8")


def percentile(values, p):
    return round(sorted(values)[int((len(values)-1)*p)], 2) if values else 0


def type_keys(c):
    latencies = []
    missing = 0
    start = time.perf_counter()
    for i, ch in enumerate("jqz72846你好世界测试终端输入流畅中文字符"):
        now = time.perf_counter()
        pos = len(c.data)
        c.send(ch)
        while ch.encode() not in c.data[pos:] and time.perf_counter() - now < .5:
            time.sleep(.001)
        if ch.encode() not in c.data[pos:]:
            missing += 1
            continue
        latencies.append((time.perf_counter()-now)*1000)
        time.sleep(max(0, start + (i+1)*.03 - time.perf_counter()))
    print("Echo ms p50/p95/max", *(percentile(latencies,p) for p in [.5,.95,1]),
          "missed 500ms deadline", missing, flush=True)


def measure(c):
    proc = next(p for p in psutil.Process().children(recursive=True) if p.exe().lower() == exe.lower())
    phases = []

    def mark(label):
        cpu = proc.cpu_times()
        phases.append((label, time.time()*1000, cpu.user+cpu.system, len(c.data)))
        print(label, flush=True)

    def mouse():
        mark("mouse")
        for _ in range(240):
            c.send("\ue000")
            time.sleep(.004)

    def long_typing():
        mark("longTyping")
        type_keys(c)
        time.sleep(.25)
        mark("clearDraft")
        c.send("\x03")
        time.sleep(.6)

    # On a busy machine ConPTY can queue hundreds of injected mouse records.
    # Measure typing before that synthetic load to avoid timing the backlog.
    keys_first = "keys-first" in sys.argv
    mark("idle")
    time.sleep(3)
    if not keys_first:
        mouse()
    mark("typing")
    type_keys(c)
    time.sleep(.2)
    mark("stream")
    c.send("\r")
    assert c.wait(lambda: b"PROFILE_DONE" in c.data, 75), q.text(c.data)[-400:]
    assert "你好世界" in str(sent[0])
    # End at first visible final marker. The status line can be partially
    # repainted and need not appear as a contiguous string in ConPTY output.
    mark("settle")
    time.sleep(1)
    if keys_first:
        long_typing()
        mouse()
    mark("scroll")
    for code in [64,65]:
        for _ in range(32):
            c.send("\ue001" if code == 64 else "\ue002")
            time.sleep(.016)
    time.sleep(.3)
    mark("drag")
    c.send("\ue003")
    time.sleep(.25)
    if not keys_first:
        long_typing()
    mark("done")
    stop(c)
    data = json.loads(Path(env["QA_PROFILE"]).read_text())
    assert any(r[1]=="frame" for r in data) and any(r[1]=="MarkdownText" for r in data)
    print("mouse tracking", [row[2:] for row in data if row[1]=="mouseTracking"])
    for (label,begin,cpu,pos),(_,end,cpu2,pos2) in zip(phases,phases[1:]):
        rows = [r for r in data if begin<=r[0]<end]
        frames = [r[2] for r in rows if r[1]=="frame"]
        native = [r[3] for r in rows if r[1]=="frame"]
        lag = [r[2] for r in rows if r[1]=="loop"]
        counts = {k:sum(r[1]==k for r in rows) for k in ("TuiApp","ContentPane","MessageRow","MarkdownText","ShimmerText","applyModelStreamingEvent","mouse","selection")}
        print(label, dict(ms=round(end-begin),cpu_ms=round(1000*(cpu2-cpu)),bytes=pos2-pos,
            frames=len(frames),fps=round(len(frames)*1000/(end-begin),1),frame_avg=round(sum(frames)/max(1,len(frames)),2),
            frame_p95=percentile(frames,.95),native_p95=percentile(native,.95),
            lag_p95=percentile(lag,.95),lag_max=percentile(lag,1),**counts),flush=True)


stop(start())
if "window" in sys.argv:
    import windows_transcript
    windows_transcript.run(exe, env, work, scratch, start, stop, session_ids)
elif "wheel" in sys.argv:
    import windows_wheel
    windows_wheel.run(q, exe, env, work, scratch, start, stop)
else:
    instrument()
    measure(start())
server.shutdown()
if scratch.resolve().parent == (root / "bin").resolve() and scratch.name.startswith("profile-"):
    shutil.rmtree("\\\\?\\" + str(scratch.resolve()))
