"""CP936 ConPTY benchmark. Run profile-windows-tui.py EXE wheel [check-wheel] [max30|max60|max120] [alt].

The fixture is injected only into a private SEA extraction. Counters time the actual
renderer. On Windows 10 set ZCODE_QA_CONPTY_DLL to Windows Terminal's side-by-side
conpty.dll. The inbox console can swallow SGR before it reaches the app.
"""
import json
from pathlib import Path
import re
import statistics
import time
import sys


def fixture():
    messages = []
    for i in range(25):
        messages.append(dict(role="user", content=f"Review patch {i} and explain the test plan. 请检查滚动记录。"))
        blocks = []
        for j in range(4):
            code = "\n".join(f"  const line{k} = source[{k}] ?? {i * 100 + 10 * j + k};" for k in range(8))
            blocks.append(f"### Stage {i}.{j} — input validation\n\n"
                          "First check **input** and the `stream` lifecycle. Then compare the results.\n\n"
                          "```ts\n" + code + "\n```\n\n"
                          f"- Case {i}.{j} preserves the original output.\n- 运行测试检查终端响应。\n")
        tool = dict(type="tool", toolCallId=f"call_{i}", toolName="Edit", status="completed",
                    detailLines=[f"src/module-{i}.ts"], output="Patch applied\nTests passed",
                    resultDisplay=dict(filePath="module.ts", lines=[], structuredPatch=[
                        dict(oldStart=1, oldLines=2, newStart=1, newLines=2, lines=[
                            " export function check(value: string) {", "-  return false;",
                            f"+  return value.length > {i};"])]))
        messages.append(dict(role="agent", content="", parts=[tool, dict(type="text", text="\n".join(blocks))]))
    return messages


def replace(js, src, dst):
    assert src in js, src
    return js.replace(src, dst, 1)


def instrument(modules, zones=False):
    files = list((modules / "@mbears/opentui-core").glob("index-*.js"))
    core = next(p for p in files if "const overallFrameTime =" in p.read_text("utf8"))
    controls = next(p for p in files if "class ScrollBoxRenderable " in p.read_text("utf8"))
    js = core.read_text("utf8")
    if "check-selection" in sys.argv:
        js = replace(js, "const sameElement = maybeRenderableId === this.lastOverRenderableNum;",
                     """qa("drag", [mouseEvent.type,mouseEvent.x,mouseEvent.y,
                        Renderable.renderablesByNumber.get(maybeRenderableId)?.constructor.name,
                        this.currentSelection?.getSelectedText()]);
                     const sameElement = maybeRenderableId === this.lastOverRenderableNum;""")
    js = replace(js, "this.stdinParser.push(data);", 'qa("stdin",data.length); this.stdinParser.push(data);')
    js = replace(js, "async startHighlight() {", 'async startHighlight() { qa("treeSitter");')
    js = replace(js, 'if (mouseEvent.type === "scroll") {', 'if (mouseEvent.type === "scroll") { qa("wheel", mouseEvent.scroll?.direction);')
    js = replace(js, "const overallStart = performance.now();",
                 "const overallStart = performance.now(); globalThis.qaStage={visible:0,hit:0,markdown:0,nodes:0};")
    js = replace(js, "this.updateLayout(deltaTime, this.renderList);",
                 """const q0=performance.now(); this.updateLayout(deltaTime, this.renderList);
                 qaStage.layout=performance.now()-q0; qaStage.nodes=this.renderList.length;""")
    js = replace(js, "const visibleChildren = this._getVisibleChildren();",
                 """const q0=performance.now(); const visibleChildren = this._getVisibleChildren();
                 qaStage.visible+=performance.now()-q0; qaStage.children=visibleChildren.length;""")
    js = replace(js, "this.lib.addToHitGrid(this.rendererPtr, x, y, width, height, id);",
                 """const q0=performance.now(); this.lib.addToHitGrid(this.rendererPtr, x, y, width, height, id);
                 qaStage.hit+=performance.now()-q0;""")
    js = replace(js, "command.renderable.render(buffer, deltaTime);",
                 """const q0=performance.now(); command.renderable.render(buffer, deltaTime);
                 const ms=performance.now()-q0; qaStage.paint=(qaStage.paint||0)+ms;
                 if (/Markdown|CodeRenderable/.test(command.renderable.constructor.name)) qaStage.markdown+=ms;""")
    js = replace(js, "this.renderNative();",
                 "const q0=performance.now(); this.renderNative(); qaStage.native=performance.now()-q0;")
    js = replace(js, "const overallFrameTime = performance.now() - overallStart;",
                 """const overallFrameTime = performance.now() - overallStart;
                 qa("frame",{...qaStage,total:overallFrameTime,top:globalThis.qaBox?.scrollTop,
                 height:globalThis.qaBox?.scrollHeight,viewport:globalThis.qaBox?.viewport.height});""")
    js = replace(js, "this.lib.destroyRenderer(this.rendererPtr);", "this.lib.destroyRenderer(this.rendererPtr); qaDump();")
    if zones:
        js += """
globalThis.qaWrap = (ctor, name, key) => {
  const fn=ctor.prototype[name];
  if(typeof fn!=="function") throw Error(name);
  ctor.prototype[name]=function(...args) {
    const t=performance.now();
    try {return fn.apply(this,args)} finally {
      qaStage[key]=(qaStage[key]||0)+performance.now()-t;
      qaStage[key+"Calls"]=(qaStage[key+"Calls"]||0)+1;
    }
  };
};
qaWrap(RootRenderable,"calculateLayout","yoga");
qaWrap(TextBufferView,"measureForDimensions","measure");
qaWrap(EditorView,"measureForDimensions","measure");
qaWrap(OptimizedBuffer,"drawFrameBuffer","blit");
qaWrap(CodeRenderable,"renderSelf","code");
"""
        if "check-selection" in sys.argv:
            js = replace(js, "const t=performance.now();\n    try {return fn",
                         """if(key==="code" && this.content.includes("我查看了") && this.screenY>=0 && this.screenY<10){
                           qaWrite(process.env.QA_ANCHOR,JSON.stringify([this.screenX+1,this.screenY+1]));
                         }
                         const t=performance.now();
    try {return fn""")
    core.write_text("""
import { writeFileSync as qaWrite } from "node:fs";
const qaData=[];
globalThis.qaStage={};
globalThis.qa=(...args)=>qaData.push([Date.now(),...args]);
function qaDump(){qaWrite(process.env.QA_PROFILE,JSON.stringify(qaData))}
process.once("exit",qaDump);
""" + js, "utf8")
    js = controls.read_text("utf8")
    js = replace(js, "this.scrollAccel = scrollAcceleration", 'if (this.id==="main-transcript") globalThis.qaBox=this; this.scrollAccel = scrollAcceleration')
    js = replace(js, "set scrollTop(value) {", 'set scrollTop(value) { if (this===globalThis.qaBox) qa("set",value);')
    js = replace(js, "recalculateBarProps() {", 'recalculateBarProps() { qa("bar");')
    js = replace(js, "updateBlocks(forceTableRefresh = false) {", 'updateBlocks(forceTableRefresh = false) { qa("parse");')
    if zones:
        js += """
qaWrap(MarkdownRenderable,"renderSelf","md");
qaWrap(TextTableRenderable,"renderSelf","table");
qaWrap(TextTableRenderable,"drawBorders","borders");
qaWrap(TextTableRenderable,"drawCells","cells");
qaWrap(TextTableRenderable,"computeLayout","tableLayout");
"""
    controls.write_text(js, "utf8")
    tui = modules / "@zcode/tui/dist/index.js"
    js = tui.read_text("utf8")
    if zones and "check-selection" in sys.argv:
        # Observe the real drag -> Ctrl+Y -> clipboard writer argument without
        # touching WinSta0. verify-windows-clipboard.py tests the native sink.
        js = replace(js, "writeClipboardText: options2.writeClipboardText",
                     'writeClipboardText: (value) => globalThis.qa("copied",value)')
    js = replace(js, "messages: transcriptMessages,", "messages: qaFixture,")
    for name in ("MessageRow", "MarkdownText", "ContentPane", "highlightShikiCodeLines"):
        js, count = re.subn(r"(function " + name + r"\([^{;]*(?:\{[^;]*?\})?\) \{)",
                            r"\1 globalThis.qa('" + name + "');", js)
        assert count == 1, name
    for fps in (30, 60, 120):
        if f"max{fps}" in sys.argv:
            js = replace(js, 'maxFps: process.platform === "win32" ? 120 : 60,', f"maxFps: {fps},")
    source = ('JSON.parse(qaRead(process.env.QA_FIXTURE,"utf8"))' if zones else json.dumps(fixture()))
    tui.write_text('import {readFileSync as qaRead} from "node:fs";\nconst qaFixture=' + source + ";\n" + js, "utf8")


def now():
    return time.time_ns() / 1e6


def describe(data, phases, outputs, zone=None):
    frames = [r[2] for r in data if r[1] == "frame" and r[2].get("height")]
    def count(rows, key):
        return sum(r[1] == key for r in rows)

    print("Fixture", dict(scenario=zone or "wheel", height=frames[-1]["height"], viewport=frames[-1]["viewport"],
                          shiki=count(data, "highlightShikiCodeLines"), parse=count(data, "parse")), flush=True)
    if zone:
        assert frames[-1]["height"] > 300
    else:
        assert frames[-1]["height"] >= 1500 and count(data, "highlightShikiCodeLines") >= 25
    results = {}
    for name, begin, last, end, start_pos, end_pos, echo in phases:
        rows = [r for r in data if begin-5 <= r[0] < end]
        fs = [r[2] for r in rows if r[1] == "frame"]
        before = next(r[2]["top"] for r in reversed(data) if r[1]=="frame" and r[0]<begin-5 and "top" in r[2])
        top = fs[-1]["top"] if fs else before
        n = max(1, len(fs))
        def avg(k):
            return round(sum(f.get(k,0) for f in fs)/n, 3)
        finish = max([last] + [t for t,pos in outputs if begin<=t<end] + [r[0] for r in rows if r[1]=="frame"])
        elapsed = max(1, finish-begin)
        total = end_pos-start_pos
        summary = dict(wheel=count(rows,"wheel"), chunks=count(rows,"stdin"), lines=before-top, top=top, mutations=count(rows,"set"),
                       frames=len(fs), ms=round(elapsed), tail=round(finish-last,1), echo=echo,
                       bytes=total, bytesPerFrame=round(total/n), KiBs=round(total/elapsed*1000/1024),
                       **{k:avg(k) for k in ("total","layout","visible","paint","markdown","hit","native","nodes","children")},
                       p95=round(sorted(f["total"] for f in fs)[int(.95*(n-1))],2) if fs else 0,
                       **{k:count(rows,k) for k in ("bar","parse","treeSitter","MessageRow","MarkdownText","highlightShikiCodeLines")})
        if zone:
            times = [r[0] for r in rows if r[1]=="frame"]
            intervals = [b-a for a,b in zip(times,times[1:])]
            summary.update(zone=zone, jitter=round(statistics.pstdev(intervals),2) if intervals else 0,
                           longestGap=max(intervals,default=0), pipeTail=round(max([last]+[t for t,_ in outputs if begin<=t<end])-last,2))
            for stage in ("yoga","measure","md","code","table","borders","cells","blit","tableLayout"):
                summary[stage]=avg(stage)
                summary[stage+"Calls"]=avg(stage+"Calls")
        print(name, json.dumps(summary), flush=True)
        results[name] = summary
        if name == "notch":
            assert summary["wheel"] == 1, "Host swallowed SGR. Set ZCODE_QA_CONPTY_DLL to modern conpty.dll"
        if name == "distance":
            notches = 0
            for row in rows:
                if row[1] == "wheel":
                    notches += 1
                elif row[1] == "frame" and before-row[2]["top"] >= 300:
                    print("First visible 300 lines", notches, "notches", round(row[0]-begin), "ms")
                    break
    if zone and "check-zones" in sys.argv:
        assert results["idle"]["bytes"] == 0
        assert results["notch"]["lines"] == 3
        for name in ("warmUp", "warmDown", "keyUp", "keyDown"):
            r = results[name]
            assert r["wheel"] == 40 and abs(r["lines"]) >= 200 and None not in r["echo"], r
            assert r["parse"] == r["treeSitter"] == r["highlightShikiCodeLines"] == 0, r
            if zone != "bash":
                assert 0 < r["tableCalls"] <= 3 and 0 < r["codeCalls"] <= 3, r
                assert r["bordersCalls"] == r["cellsCalls"] == 0, r
                assert r["bytesPerFrame"] < 9000, r
        print("PASS", zone, "wheel movement, echo, cached blocks and VT output", flush=True)
    if zone=="report" and "check-selection" in sys.argv:
        copied = [r[2] for r in data if r[1]=="copied"]
        print("Drag",ascii([r[2] for r in data if r[1]=="drag"])[:350],flush=True)
        print("Selected",ascii(copied)[:450],flush=True)
        assert any("我查看了 runs/" in item for item in copied)
    if "check-wheel" in sys.argv:
        assert results["idle"]["bytes"] == 0
        assert results["notch"]["lines"] == 3
        for name in ("up", "down"):
            assert results[name]["wheel"] == 96 and abs(results[name]["lines"]) >= 300
            assert results[name]["mutations"] < 96 and None not in results[name]["echo"]
        for name in ("chunkUp", "chunkDown"):
            assert results[name]["wheel"] == 64 and results[name]["mutations"] == 1
        assert results["pageup"]["lines"] > 0 and results["pagedown"]["lines"] < 0
        assert results["home"]["top"] == 0 and results["end"]["top"] > 1500
        print("PASS: wheel movement, coalescing, keyboard navigation and echo", flush=True)


def run(q, exe, env, work, scratch, start, stop):
    modules = next((scratch / "zcode/Cache/sea-assets").glob("*/*/*/node_modules"))
    zones = "zones" in sys.argv
    instrument(modules, zones)
    if zones:
        from windows_report import fixtures
        for name, messages in fixtures():
            if "decstbm" in sys.argv:
                env["QA_WIDTH"]="150" if name=="sidebar" else "112"
                if "report-only" in sys.argv and name!="report":
                    continue
            path=scratch/"fixture.json"
            path.write_text(json.dumps(messages,ensure_ascii=False),"utf8")
            env["QA_FIXTURE"]=str(path)
            env["QA_ANCHOR"]=str(scratch/"anchor.json")
            print("Zone",name,"messages",len(messages),"source lines",sum(len(m["content"].splitlines()) for m in messages),flush=True)
            measure(env,start,stop,name)
        return
    measure(env,start,stop)


def measure(env,start,stop,zone=None):
    if "alt" in sys.argv:
        env["OTUI_USE_ALTERNATE_SCREEN"] = "true"
    outputs = []
    class Capture(bytearray):
        def extend(self, buf):
            super().extend(buf)
            outputs.append((now(), len(self)))

    c = start()
    c.data = Capture(c.data)
    outputs.append((now(), len(c.data)))
    print("Startup", Path(env["QA_STATE"]).read_text().splitlines()[-3:],
          "modes", re.findall(rb'\x1b\[\?(?:10\d\d|9)\w', c.data), flush=True)
    time.sleep(3 if "decstbm" in sys.argv else 5)
    phases = []
    def burst(name, token, n, interval=0, key=""):
        pos = len(c.data)
        begin = now()
        echoes = []
        def type_key(ch):
            echoes.append((now(), len(c.data), ch.encode()))
            c.send(ch)
        if interval:
            for i in range(n):
                time.sleep(max(0, (begin + interval*i-now())/1000))
                c.send(token)
                if key and i==n//2:
                    type_key(key[0])
        elif token:
            c.send(token*n)
        last = now()
        if key:
            type_key(key[-1])
        time.sleep(.55 if token else 1)
        until = now()+15_000
        while now()<until and (now()-outputs[-1][0]<180 or any(ch not in c.data[p:] for _,p,ch in echoes)):
            time.sleep(.02)
        echo = []
        for t,p,ch in echoes:
            index = c.data.find(ch,p)
            echo.append(round(next(at for at,size in outputs if size>=index+len(ch))-t,1) if index>=0 else None)
        phases.append((name,begin,last,now(),pos,len(c.data),echo))
        if "decstbm" in sys.argv and n > 1:
            raw = bytes(c.data[pos:])
            frames = re.findall(rb"\x1b\[\?2026h.*?\x1b\[\?2026l", raw, re.S)
            assert frames and b"".join(frames)==raw, (len(frames), len(raw))
            tail=max([last]+[t for t,_ in outputs if t>=begin])-last
            print("Wire",json.dumps(dict(zone=zone,phase=name,sent=n,frames=len(frames),bytes=len(raw),
                cjk=len(re.findall(r"[\u3000-\u303f\u3400-\u9fff\uff01-\uff60]",raw.decode("utf8"))),
                hits=len(re.findall(rb"\x1b\[\d+;\d+r\x1b\[\d+[ST]",raw)),tail=round(tail,2),
                alt=b"\x1b[?1049h" in c.data)),flush=True)
            # Keep phase boundaries disjoint despite the small timestamp
            # tolerance used to correlate Date.now and the pipe reader.
            time.sleep(.15)
            return
        if zone and name=="warmUp":
            raw = bytes(c.data[pos:])
            plain = re.sub(rb"\x1b\[[0-?]*[ -/]*[@-~]", b"", raw)
            frames = re.findall(rb"\x1b\[\?2026h.*?\x1b\[\?2026l",raw,re.S)
            print("Frame bytes", [len(frame) for frame in frames], flush=True)
            if zone != "bash":
                text = plain.decode("utf8")
                assert "复核" in text and "原始" in text and "→" in text and "│" in text
                assert "�" not in text and "鈹€" not in text
            print("Output",zone,"bytes",len(raw),"nonCSI",len(plain),"colors",raw.count(b"m"),flush=True)
        print("Sent", name, len(c.data)-pos, echo, flush=True)
        time.sleep(.15)

    burst("idle", "", 0)
    up, down = "\x1b[<64;18;15M", "\x1b[<65;18;15M"
    burst("notch", up, 1)
    if "decstbm" in sys.argv:
        for label,n,delay in (("real",30,30),("fast",40,12)):
            burst(label+"Up",up,n,delay)
            burst(label+"Down",down,n,delay)
        if "capture" in sys.argv:
            Path(".build/qa11/"+zone+".bin").write_bytes(c.data)
        stop(c)
        describe(json.loads(Path(env["QA_PROFILE"]).read_text("utf8")),phases,outputs,zone)
        return
    if zone:
        for label in ("first","warm"):
            burst(label+"Up",up,40,12)
            burst(label+"Down",down,40,12)
        if zone == "report" and "check-selection" in sys.argv:
            c.send("\x1b[H")
            time.sleep(.4)
            x,y=json.loads(Path(env["QA_ANCHOR"]).read_text())
            print("Anchor",x,y,flush=True)
            for seq in (f"\x1b[<0;{x};{y}M",f"\x1b[<32;{x+8};{y}M",f"\x1b[<32;{x+40};{y}M",f"\x1b[<0;{x+40};{y}m","\x19","\x1b[F"):
                c.send(seq)
                time.sleep(.15)
        burst("keyUp",up,40,12,"鹊鹤")
        burst("keyDown",down,40,12,"鲸鲤")
        if zone=="multi":
            burst("crossUp",up,145,10)
            burst("crossDown",down,145,10)
        c.send("\x03")
        time.sleep(.6)
        stop(c)
        describe(json.loads(Path(env["QA_PROFILE"]).read_text("utf8")),phases,outputs,zone)
        return
    burst("up", up, 96, 10, "鹊鹤")
    burst("down", down, 96, 10, "鲸鲤")
    burst("chunkUp", up, 64)
    burst("chunkDown", down, 64)
    burst("tailUp", up, 80, 12)
    burst("tailDown", down, 80, 12)
    burst("distance", up, 300, 10)
    c.send("\x03")
    time.sleep(.6)
    for name, code in (("end","F"),("pageup","5~"),("pagedown","6~"),("home","H"),("end","F")):
        burst(name, "\x1b["+code, 1)
    stop(c)
    describe(json.loads(Path(env["QA_PROFILE"]).read_text("utf8")), phases, outputs)
