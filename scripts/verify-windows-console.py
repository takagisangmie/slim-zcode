"""Windows x64, Python 3.11+, Git, default console CP936. No third-party packages.
python -B scripts/verify-windows-console.py bin/slim-zcode.exe
Pass apps/zcode-cli/packages/cli/dist/zcode.cjs to exercise the non-SEA build.
"""
import ctypes as ct
import ctypes.wintypes as wt
import _winapi as win
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

root = Path(__file__).resolve().parents[1]
kernel = ct.WinDLL("kernel32", use_last_error=True)
kernel.GetStdHandle.restype = wt.HANDLE
kernel.CreateJobObjectW.restype = wt.HANDLE


def console_state():
    def mode(fd):
        m = wt.DWORD()
        kernel.GetConsoleMode(wt.HANDLE(kernel.GetStdHandle(fd)), ct.byref(m))
        return m.value
    return [kernel.GetConsoleCP(), kernel.GetConsoleOutputCP(), mode(-10), mode(-11)]


def host():
    # This parent stays attached while the CLI runs. It never sets either code page.
    with open(os.environ["QA_STATE"], "w", encoding="ascii") as status:
        def record(state):
            print(json.dumps(state), file=status, flush=True)
        before = console_state()
        record(before)
        proc = sp.Popen(sys.argv[2:])
        previous = before
        while proc.poll() is None:
            state = console_state()
            if state != previous:
                record(state)
                previous = state
            time.sleep(0.02)
        record(console_state())
        pids = (wt.DWORD * 100)()
        record({"exit": proc.returncode, "attached": kernel.GetConsoleProcessList(pids, 100)})
        return proc.returncode


if sys.argv[1:2] == ["--host"]:
    sys.exit(host())


class Startup(ct.Structure):
    # STARTUPINFOEXW on x64. Only cb and lpAttributeList are used.
    _fields_ = [("cb", wt.DWORD), ("fields", ct.c_byte * 100), ("attrs", wt.LPVOID)]


class ProcessInfo(ct.Structure):
    _fields_ = [("process", wt.HANDLE), ("thread", wt.HANDLE), ("pid", wt.DWORD), ("tid", wt.DWORD)]


def check(rc):
    if not rc:
        raise ct.WinError(ct.get_last_error())


def text(data):
    return re.sub(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9]|.)",
                  "", bytes(data).decode("utf-8", "replace")).replace("\r", "")


class Console:
    def __init__(self, command, env, cwd):
        self.data = bytearray()
        self.state = Path(env["QA_STATE"])
        reader, self.stdin = win.CreatePipe(None, 0)
        self.stdout, writer = win.CreatePipe(None, 0)
        self.hpc = wt.HANDLE()
        hr = kernel.CreatePseudoConsole(124 | (38 << 16), wt.HANDLE(reader), wt.HANDLE(writer), 0, ct.byref(self.hpc))
        if hr:
            raise OSError(f"CreatePseudoConsole failed {hr:#x}")
        win.CloseHandle(reader)
        win.CloseHandle(writer)
        size = ct.c_size_t()
        kernel.InitializeProcThreadAttributeList(None, 1, 0, ct.byref(size))
        attrs = ct.create_string_buffer(size.value)
        check(kernel.InitializeProcThreadAttributeList(attrs, 1, 0, ct.byref(size)))
        check(kernel.UpdateProcThreadAttribute(attrs, 0, 0x20016, self.hpc, ct.sizeof(self.hpc), None, None))
        si = Startup(cb=ct.sizeof(Startup), attrs=ct.addressof(attrs))
        pi = ProcessInfo()
        block = ct.create_unicode_buffer("\0".join(f"{k}={v}" for k, v in sorted(env.items())) + "\0\0")
        args = ct.create_unicode_buffer(sp.list2cmdline([sys.executable, "-B", str(Path(__file__).resolve()), "--host", *command]))
        saved = {fd: win.GetStdHandle(fd) for fd in (-10, -11, -12)}
        try:
            for fd in saved:
                check(kernel.SetStdHandle(fd, None))
            # Start suspended so the job accounts for the entire process tree.
            check(kernel.CreateProcessW(None, args, None, None, False, 0x80404, block, str(cwd), ct.byref(si), ct.byref(pi)))
            self.job = wt.HANDLE(kernel.CreateJobObjectW(None, None))
            check(kernel.AssignProcessToJobObject(self.job, wt.HANDLE(pi.process)))
            check(kernel.ResumeThread(wt.HANDLE(pi.thread)) != -1)
        finally:
            for fd, h in saved.items():
                kernel.SetStdHandle(fd, wt.HANDLE(h))
            kernel.DeleteProcThreadAttributeList(attrs)
        win.CloseHandle(pi.thread)
        self.process = pi.process
        self.reader = threading.Thread(target=self.drain, daemon=True)
        self.reader.start()

    def drain(self):
        while True:
            try:
                buf, _ = win.ReadFile(self.stdout, 65536)
            except OSError:
                return
            if not buf:
                return
            self.data.extend(buf)

    def send(self, s):
        win.WriteFile(self.stdin, s.encode("utf-8"))

    def alive(self):
        return win.WaitForSingleObject(self.process, 0) == win.WAIT_TIMEOUT

    def wait(self, predicate, timeout=35):
        end = time.monotonic() + timeout
        while not predicate() and self.alive() and time.monotonic() < end:
            time.sleep(0.08)
        return predicate()

    def active(self):
        # JOBOBJECT_BASIC_ACCOUNTING_INFORMATION.ActiveProcesses
        info = (wt.DWORD * 12)()
        check(kernel.QueryInformationJobObject(self.job, 1, ct.byref(info), ct.sizeof(info), None))
        return info[10]

    def expect(self, token, start=0, timeout=50):
        if not self.wait(lambda: token in text(self.data[start:]), timeout):
            raise AssertionError((token, text(self.data[start:])[-640:]))
        time.sleep(0.45)

    def enter(self, line, expected=None):
        start = len(self.data)
        self.send(line)
        time.sleep(0.32)
        self.send("\r")
        if expected:
            self.expect(expected, start)
        print("input", line, "=>", expected or "exit", flush=True)

    def close(self):
        if self.active():
            kernel.TerminateJobObject(self.job, 1)
        kernel.ClosePseudoConsole(self.hpc)
        self.reader.join(3)
        for handle in (self.stdin, self.stdout, self.process, self.job.value):
            win.CloseHandle(handle)


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests.append(req)
        print("SSE", len(requests), req.get("model"), flush=True)
        last = req["messages"][-1]["content"]
        tool = None
        reply = "Hello 你好 世界 SUCCESS" + str(len(requests))
        if "READ_SAMPLE" in str(last) and "tool_result" not in str(last) and "<summary>" not in str(last):
            tool = ("Read", {"file_path": str(work / "sample.txt")})
        if "WRITE_SAMPLE" in str(last) and "tool_result" not in str(last) and "<summary>" not in str(last):
            tool = ("Write", {"file_path": str(work / "approved.txt"), "content": "allowed"})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()

        def send(kind, **kwargs):
            data = json.dumps({"type": kind, **kwargs}, ensure_ascii=False)
            self.wfile.write(("event: " + kind + "\ndata: " + data + "\n\n").encode())
            self.wfile.flush()

        send("message_start", message=dict(id=f"msg_{len(requests)}", type="message", role="assistant",
            model=req["model"], content=[], stop_reason=None, usage=dict(input_tokens=11000, output_tokens=0)))
        if tool:
            send("content_block_start", index=0, content_block=dict(type="tool_use", name=tool[0], input={}, id=f"call_{len(requests)}"))
            send("content_block_delta", index=0, delta=dict(type="input_json_delta", partial_json=json.dumps(tool[1])))
        else:
            send("content_block_start", index=0, content_block=dict(type="text", text=""))
            for part in [reply[:6], reply[6:]]:
                send("content_block_delta", index=0, delta=dict(type="text_delta", text=part))
                time.sleep(0.15)
        send("content_block_stop", index=0)
        send("message_delta", delta=dict(stop_reason="tool_use" if tool else "end_turn", stop_sequence=None), usage=dict(output_tokens=32))
        send("message_stop")


def last_content(index):
    return requests[index]["messages"][-1]["content"]


def interactive(c):
    start = time.monotonic()
    c.expect("No MCP servers configured", timeout=300)
    print("ready in %.2fs" % (time.monotonic() - start), flush=True)
    assert all(ch in text(c.data) for ch in "█─╭")
    c.enter("hello", "SUCCESS1")
    c.enter("你好", "SUCCESS2")
    assert last_content(0)[-1]["text"] == "hello"
    assert last_content(1)[-1]["text"] == "你好"
    assert "Hello 你好 世界" in text(c.data)
    c.enter("READ_SAMPLE", "SUCCESS4")
    assert "READ_OK 测试" in str(last_content(3))

    target = work / "approved.txt"
    c.enter("WRITE_SAMPLE", "Approval required: Write")
    assert not target.exists()
    c.send("\r")  # Default choice is Deny.
    c.expect("SUCCESS6")
    assert "Denied in TUI" in str(last_content(5)) and not target.exists()
    c.enter("WRITE_SAMPLE", "Approval required: Write")
    assert not target.exists()
    for _ in range(2):
        c.send("\x1b[A")
        time.sleep(0.25)
    c.send("\r")  # Allow once.
    c.expect("SUCCESS8")
    assert "tool_result" in str(last_content(7)) and target.read_text().strip() == "allowed"
    print("Read, denied Write and Allow once verified", flush=True)
    c.enter("/help", "Use /help")
    c.enter("/model", "Model switched to anthropic/claude-sonnet-4-6")
    c.enter("/mode", "Mode switched to plan")
    c.enter("/mode build", "Mode switched to build")
    assert len(requests) == 8
    c.enter("/compact", "Compacted")
    assert len(requests) == 9 and "<summary>" in str(last_content(8))
    c.enter("/sessions", "Select a session to resume")
    c.send("\x1b")
    time.sleep(0.7)
    c.enter("/exit")
    assert len(requests) == 9


def run(command, name):
    requests.clear()
    state = scratch / (name + ".jsonl")
    env["QA_STATE"] = str(state)
    c = Console(command, env, work)
    try:
        if name == "tui":
            interactive(c)
        elif name == "ctrl-c":
            c.expect("No MCP servers configured", timeout=100)
            c.send("\x03")
            c.expect("again to exit")
            c.send("\x03")
        assert c.wait(lambda: not c.alive(), 240), "exit timed out"
        c.reader.join(0.2)
        log = [json.loads(line) for line in state.read_text().splitlines()]
        print(name, log, "active", c.active(), "requests", len(requests), flush=True)
        assert log[0][:2] == [936, 936], "requires unmodified native CP936"
        assert any(s[:2] == [65001, 65001] and s[3] & 4 for s in log[:-1])
        assert log[-2] == log[0]
        assert log[-1] == {"exit": 0, "attached": 1} and c.active() == 0
        assert all(r["stream"] for r in requests)
        output = text(c.data)
        for bad in ("鈻", "鈹", "Gi=31337", "�", "Unhandled", "Unknown command:", "Turn execution failed", "https://zcode.z.ai"):
            assert bad not in output, bad
        if name in ("tui", "ctrl-c"):
            assert re.findall(rb"\x1b\[\?25[hl]", c.data)[-1] == b"\x1b[?25h"
        elif name == "doctor":
            assert "zcode doctor" in output and "platform: win32/x64" in output
            assert "sea: " + ("no" if command[-2].endswith(".cjs") else "yes") in output
        elif name == "headless":
            assert "Hello 你好 世界 SUCCESS1" in output
            assert last_content(0)[-1]["text"] == "hello 你好"
    finally:
        (scratch / (name + ".out")).write_bytes(c.data)
        c.close()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    requests = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (root / "bin").mkdir(exist_ok=True)
    scratch = Path(tempfile.mkdtemp(dir=root / "bin", prefix="conpty-"))
    print(scratch, "ACP", kernel.GetACP(), flush=True)
    work = scratch / "work"
    work.mkdir()
    keep = {"PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "PROGRAMFILES",
            "PROGRAMFILES(X86)", "OS", "PROCESSOR_ARCHITECTURE"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    for k in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"):
        env[k] = str(scratch)
    env.update(ZCODE_PROVIDER="anthropic", ZCODE_MODEL="claude-sonnet-4-6", ZCODE_API_KEY="local-only",
               ZCODE_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1", NO_PROXY="127.0.0.1,localhost")

    def git(*args):
        return sp.check_output(["git", *args], cwd=work, env=env)

    git("init", "-q")
    (work / "sample.txt").write_text("READ_OK 测试", encoding="utf-8")
    command = [str(Path(sys.argv[1]).resolve())]
    if command[0].endswith(".cjs"):
        command.insert(0, shutil.which("node"))
    run(command + ["doctor"], "doctor")
    run(command + ["-p", "hello 你好"], "headless")
    run(command, "tui")
    run(command, "ctrl-c")
    server.shutdown()
    assert git("status", "--porcelain").splitlines() == [b"?? approved.txt", b"?? sample.txt"]
    assert set(p.name for p in work.iterdir()) == {".git", "approved.txt", "sample.txt"}
    if not os.getenv("KEEP_CONPTY_LOGS"):
        # Runtime caches can contain paths longer than MAX_PATH on Windows.
        if scratch.resolve().parent != (root / "bin").resolve() or not scratch.name.startswith("conpty-"):
            raise ValueError(f"Unexpected test directory {scratch}")
        shutil.rmtree("\\\\?\\" + str(scratch.resolve()))
    print("PASS: CP936 console, UTF-8, job/process cleanup and isolated Git workspace", flush=True)
