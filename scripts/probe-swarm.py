"""Headless Windows SEA swarm regression. argv[1] is .15, optional argv[2] is the .14 baseline."""
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import time
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess as sp
import sys
import tempfile
import threading

root = Path(__file__).resolve().parents[1]
exe = str(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "bin/slim-zcode.exe")
scratch = Path(tempfile.mkdtemp(prefix="swarm-", dir=root / "bin"))
work = scratch / "work"
work.mkdir()
env = {k: v for k, v in os.environ.items() if k.upper() in {
    "PATH", "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "PROGRAMFILES", "OS", "PROCESSOR_ARCHITECTURE"}}
for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"):
    env[k] = str(scratch)
env.update(ZCODE_PROVIDER="anthropic", ZCODE_MODEL="claude-sonnet-4-6", ZCODE_SWARM_MODELS="claude-other",
           ZCODE_API_KEY="local-only", NO_PROXY="127.0.0.1,localhost", GIT_CONFIG_NOSYSTEM="1",
           GIT_CEILING_DIRECTORIES=str(scratch),  # Never discover the release repo above the fixture.
           GIT_AUTHOR_NAME="QA", GIT_COMMITTER_NAME="QA", GIT_AUTHOR_EMAIL="qa@example.test",
           GIT_COMMITTER_EMAIL="qa@example.test")
requests = []
calls = Counter()
parallel = threading.Barrier(2, timeout=22)
names = {"swarm", "read_board", "post_message", "swarm_wait"}
phase = "seed"
plan = [
    ("swarm", dict(action="add", name="worker", brief="inspect", tasks=["one", "two"], fork="coordinator", workspace="branch")),
    ("swarm_wait", dict(since=2, timeout_ms=15000)),
    ("read_board", {}),
    ("swarm", dict(action="add", name="shared", brief="verify", workspace="share")),
    ("swarm_wait", dict(timeout_ms=1000)),
    ("read_board", {}),
    ("post_message", {"message":"@worker-1 check once more"}),
    ("swarm_wait", dict(timeout_ms=5000)),
]


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        req = json.loads(raw)
        sid = self.headers["x-session-id"]
        system = str(req.get("system"))
        worker = re.search(r"You are swarm worker ([a-z0-9_-]+)", system)
        role = worker[1] if worker else "coordinator" if "You are the swarm coordinator" in system else "normal"
        index = calls[role]
        calls[role] += 1
        requests.append((role, sid, raw, req))
        last = str(req["messages"][-1]["content"])
        print(phase, role, index, req["model"], sid, last[:245], flush=True)
        if phase == "tui" and role == "screen":
            time.sleep(1.8)
        tool = None
        if phase in ("non-git", "unborn"):
            if role == "coordinator" and index < 2:
                tool = ("swarm", dict(action="add", name=("triage-s01", "isolated")[index],
                                      brief="read the fixture", workspace=("share", "branch")[index]))
            elif role == "triage-s01" and index == 0:
                tool = ("Read", {"file_path": "caller.txt"})
        elif phase == "goal" and role == "coordinator" and index < len(plan):
            tool = plan[index]
        elif phase == "goal" and role.startswith("worker-"):
            if index == 0:
                parallel.wait()
                tool = ("Read", {"file_path": "sample.txt"})
            elif index == 1:
                tool = ("post_message", {"message": "@coordinator found " + role, "channel": "findings"})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()

        def send(kind, **kwargs):
            self.wfile.write(("event: " + kind + "\ndata: " + json.dumps(dict(type=kind, **kwargs)) + "\n\n").encode())

        usage = dict(input_tokens=10500, output_tokens=10)
        message = dict(id="msg_test", type="message", role="assistant", model=req["model"],
                       content=[], stop_reason=None, usage=usage)
        send("message_start", message=message)
        if tool:
            block = dict(type="tool_use", name=tool[0], input={}, id=f"call_{role}_{index}")
            delta = dict(type="input_json_delta", partial_json=json.dumps(tool[1]))
        else:
            block = dict(type="text", text="")
            delta = dict(type="text_delta", text="SWARM_OK_" + role)
        send("content_block_start", index=0, content_block=block)
        send("content_block_delta", index=0, delta=delta)
        send("content_block_stop", index=0)
        send("message_delta", delta=dict(stop_reason="tool_use" if tool else "end_turn", stop_sequence=None), usage=usage)
        send("message_stop")


def run(text, resume=None, binary=exe, cwd=work):
    requests.clear()
    args = [binary, "-p", text]
    if resume:
        args += ["--resume", "sess_" + resume]
    result = sp.run(args, cwd=cwd, env=env, capture_output=True, timeout=100, creationflags=sp.CREATE_NO_WINDOW)
    out = result.stdout.decode("utf8", "replace")
    print(text, result.returncode, out[:400], flush=True)
    assert result.returncode == 0, (out, result.stderr[-1400:])
    return out


def git(*args):
    return sp.check_output(["git", *args], cwd=work, env=env, creationflags=sp.CREATE_NO_WINDOW).decode().strip()


def prefix(raw, key):
    text = raw.decode()
    pos = text.index('"' + key + '":') + len(key) + 3
    return text[pos:json.JSONDecoder().raw_decode(text, pos)[1]].encode()


def check_no_head(kind):
    global phase
    phase = kind
    calls.clear()
    cwd = scratch / kind
    cwd.mkdir()
    (cwd / "caller.txt").write_text("INHERITED_SENTINEL_" + kind, encoding="utf8")
    (cwd / "keep").mkdir()
    (cwd / "keep" / "untouched.bin").write_bytes(bytes(range(256)))
    if kind == "unborn":
        sp.check_call(["git", "init", "-q"], cwd=cwd, env=env, creationflags=sp.CREATE_NO_WINDOW)
    check = sp.run(["git", "rev-parse", "--is-inside-work-tree", "--verify", "--quiet", "HEAD^{commit}"],
                   env=env, cwd=cwd, capture_output=True, creationflags=sp.CREATE_NO_WINDOW)
    assert check.returncode and (b"true" in check.stdout) == (kind == "unborn"), check

    def snapshot():
        return {p.relative_to(cwd): p.read_bytes() if p.is_file() else None for p in cwd.rglob("*")}

    original = snapshot()
    trace = scratch / (kind + "-git.jsonl")
    env["GIT_TRACE2_EVENT"] = trace.as_posix()
    assert "SWARM_OK_coordinator" in run("/swarm inspect caller files", cwd=cwd)
    main = [b for r, _, _, b in requests if r == "coordinator"]
    assert len(main) == 3, calls
    schema = next(t for t in main[0]["tools"] if t["name"] == "swarm")
    assert "inherit" in schema["input_schema"]["properties"]["workspace"]["description"]
    assert "non-Git" in schema["description"]
    def result(body):
        return next(block for block in body["messages"][-1]["content"] if block["type"] == "tool_result")

    share = result(main[1])
    assert not share.get("is_error"), share
    added = json.loads(share["content"])
    assert added["added"] == ["triage-s01"] and "fell back from share to inherit" in added["warnings"][0], added
    branch = result(main[2])
    assert branch.get("is_error") and "requires a Git repository with HEAD" in str(branch), branch
    assert 'workspace="inherit"' in branch["content"], branch
    assert "Command failed" not in str(branch)
    assert calls["isolated"] == 0 and calls["triage-s01"] == 2
    assert any("INHERITED_SENTINEL_" + kind in str(b["messages"]) for r, _, _, b in requests if r == "triage-s01")
    sid = requests[0][1]
    def load_board():
        for f in (scratch / ".zcode" / "cli" / "swarm").glob("*/board.json"):
            state = json.loads(f.read_text(encoding="utf8"))
            if state["coordinator"]["sessionId"] == "sess_" + sid:
                assert not list(f.parent.glob("sess_*"))
                return state
        raise AssertionError("No board for " + sid)

    worker, = load_board()["members"]
    assert worker["workspaceMode"] == "inherit" and Path(worker["workspaceDir"]) == cwd, worker
    assert snapshot() == original
    assert "killed" in run("/swarm kill triage-s01", sid, cwd=cwd) and not requests
    assert load_board()["members"][0]["state"] == "killed"
    assert cwd.is_dir() and snapshot() == original
    del env["GIT_TRACE2_EVENT"]
    commands = [e["argv"] for e in map(json.loads, trace.read_text(encoding="utf8").splitlines())
                if e.get("event") == "start"]
    assert sum("HEAD^{commit}" in cmd for cmd in commands) >= 2, commands
    assert not any("worktree" in cmd and ("add" in cmd or "remove" in cmd) for cmd in commands), commands
    print("PASS", kind, "share warning, inherited cwd, actionable branch error, resumed kill, no worktree operations")


server = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
threading.Thread(target=server.serve_forever, daemon=True).start()
env["ZCODE_BASE_URL"] = f"http://127.0.0.1:{server.server_port}/v1"
try:
    git("init", "-q")
    (work / "sample.txt").write_text("ISOLATED_FIXTURE", encoding="utf8")
    git("add", "sample.txt")
    git("update-ref", "HEAD", git("commit-tree", git("write-tree"), "-m", "temporary fixture"))
    if len(sys.argv) > 2:
        run("HISTORY_SEED", binary=str(Path(sys.argv[2]).resolve()))
        baseline = requests[0][2]
    run("HISTORY_SEED")
    _, sid, raw, req = requests[0]
    assert not names.intersection(t["name"] for t in req["tools"])
    if len(sys.argv) > 2:
        for key in ("tools", "system"):
            a, b = prefix(baseline, key), prefix(raw, key)
            if a != b:
                pos = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
                raise AssertionError((key, pos, a[pos:pos+120], b[pos:pos+120]))
            print(key, len(a), "bytes identical")
    phase = "goal"
    assert "SWARM_OK_coordinator" in run("/swarm inspect the fixture", sid)
    assert not parallel.broken
    assert len({session for _, session, _, _ in requests}) == 4
    for worker in ("worker-1","worker-2"):
        # No orphaned tool_use from the coordinator's in-flight add in the seed.
        first = next(b for r, _, _, b in requests if r == worker)
        assert "call_coordinator_0" not in str(first["messages"]), first["messages"][-3:]
    for role, _, _, body in requests:
        assert names.issubset(t["name"] for t in body["tools"]), role
        if role.startswith("worker-"):
            assert "HISTORY_SEED" in str(body["messages"])
    assert calls["worker-1"] == 4 and calls["worker-2"] == 3 and calls["shared"] == 1, calls
    for role in ("worker-1", "worker-2"):
        assert any("ISOLATED_FIXTURE" in str(b["messages"]) for r, _, _, b in requests if r == role)
    main = [b for r, _, _, b in requests if r == "coordinator"]
    assert "found worker-" in str(main[2]["messages"][-1])
    assert "latestSeq" in str(main[3]["messages"][-1])
    assert '"woke":["worker-1"]' in str(main[7]["messages"][-1])
    trees = git("worktree", "list", "--porcelain")
    assert trees.count("worktree ") == 4 and trees.count("branch refs/heads/swarm/") == 2
    assert trees.splitlines().count("detached") == 1
    assert "warnings" not in str(main[1]["messages"][-1]) + str(main[4]["messages"][-1])
    first_id = next(s for r,s,_,_ in requests if r == "worker-1")
    phase = "resume"
    status = run("/swarm status", sid)
    assert "worker-1 | stopped" in status and "shared | stopped" in status and not requests
    board = run("/swarm board findings 2", sid)
    assert "found worker-1" in board and "found worker-2" in board and not requests
    assert "claude-other" in run("/swarm model worker-1 claude-other", sid) and not requests
    run("/swarm post @worker-1 review again", sid)
    if not requests:
        print(json.loads(next(scratch.rglob("board.json")).read_text(encoding="utf8"))["posts"][-1], flush=True)
    assert len(requests) == 1 and requests[0][0] == "worker-1"
    assert requests[0][1] == first_id
    assert requests[0][3]["model"] == "claude-other" and "found worker-1" in str(requests[0][3]["messages"])
    run("/swarm add local verify locally", sid)
    assert len(requests) == 1 and requests[0][0] == "local"
    assert "renamed" in run("/swarm title renamed", sid) and not requests
    assert "killed" in run("/swarm kill all", sid) and not requests
    run("/swarm post @all nobody", sid)
    assert not requests
    assert "nobody" in run("/swarm board", sid)
    assert git("worktree", "list", "--porcelain").count("worktree ") == 1
    assert not git("status", "--porcelain")
    assert not list(next(scratch.rglob("board.json")).parent.glob("sess_*"))
    check_no_head("non-git")
    check_no_head("unborn")
    if os.getenv("WT_SESSION") == "test":
        spec = importlib.util.spec_from_file_location("console", Path(__file__).with_name("verify-windows-console.py"))
        console = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(console)
        phase = "tui"
        c = console.Console([exe], dict(env, WT_SESSION="test", QA_STATE=str(scratch / "host.log")), work)
        try:
            c.expect("MCP servers configured", timeout=90)
            c.enter("/swarm status", "Swarm inactive")
            c.enter("/swarm add screen check", "Swarm: 1 working")
            time.sleep(2.3)
            c.enter("/swarm board", "SWARM_OK_screen")
            c.enter("/swarm kill all", "killed")
            c.enter("/exit")
            assert c.wait(lambda: not c.alive(), 45)
            assert json.loads(c.state.read_text().splitlines()[-1]) == {"exit":0, "attached":1}
        finally:
            c.close()
        assert not git("status", "--porcelain")
    print("PASS swarm, parallel workers, fork, local commands, resume, cleanup")
finally:
    server.shutdown()
    def writable_retry(func, path, exc):
        if not isinstance(exc, PermissionError):
            raise exc
        os.chmod(path, stat.S_IWRITE)
        func(path)

    assert scratch.resolve().parent == root / "bin" and scratch.name.startswith("swarm-")
    shutil.rmtree("\\\\?\\" + str(scratch.resolve()), onexc=writable_retry)
