"""Headless /resume projection benchmark for profile-windows-tui.py EXE window [baseline].

Use a real isolated session, substituting the large synthetic restore result only at
the TUI boundary of the private SEA extraction. No SQL or database modifications.
"""
from pathlib import Path
import json
import subprocess
import sys
import time


def instrument(modules):
    files = list((modules / "@mbears/opentui-core").glob("index-*.js"))
    controls = next(p for p in files if "class ScrollBoxRenderable " in p.read_text("utf8"))
    js = controls.read_text("utf8")
    hook = "this.scrollAccel = scrollAcceleration"
    assert hook in js
    controls.write_text(js.replace(hook, 'if(this.id==="main-transcript")globalThis.qaBox=this; '+hook, 1), "utf8")
    renderer = next(p for p in files if "this.stdinParser.push(data);" in p.read_text("utf8"))
    js = renderer.read_text("utf8").replace("this.stdinParser.push(data);", r"""
      const key = data.toString();
      if(key==="\ue007"){qaSample();return;}
      this.stdinParser.push(Buffer.from(key.replace(/\ue004/g,"\x1b[H").replace(/\ue005/g,"\x1b[F")
        .replace(/\ue001/g,"\x1b[<64;18;15M").replace(/\ue006/g,"\x1b[5~")));
    """, 1)
    renderer.write_text("""
import {appendFileSync as qaWrite} from "node:fs";
import {setFlagsFromString as qaFlags} from "node:v8";
import {runInNewContext as qaEval} from "node:vm";
qaFlags("--expose_gc");
const qaGC=qaEval("gc");
function qaSample(){
  const box=globalThis.qaBox;
  const count=node=>1+(node.getChildren?.()??[]).reduce((total,child)=>total+count(child),0);
  const children=box.content.getChildren().length;
  const nodes=count(box.content)-1;
  qaGC();qaGC();
  const {rss,heapUsed}=process.memoryUsage();
  qaWrite(process.env.QA_PROFILE, JSON.stringify({children,nodes,rss,heapUsed,top:box.scrollTop,
    height:box.scrollHeight,viewport:box.viewport.height})+"\\n");
}
""" + js, "utf8")
    tui = modules / "@zcode/tui/dist/index.js"
    js = tui.read_text("utf8")
    hook = "const restored = result.restoredMessages ?"
    assert hook in js
    js = js.replace(hook, """
    if(result.restoredMessages) {
      const messages=[];
      for(let i=0;i<125;i++) {
        messages.push({id:"u"+i,role:"user",content:"Review patch "+i});
        const output=Array.from({length:512},(_,j)=>i+" row "+j+" "+ "a".repeat(246)).join("\\n");
        const thought="Analysis "+i+"\\n"+Buffer.alloc(65536,65+i%26).toString();
        const parts=[{type:"thought",text:thought},
          {type:"tool",status:"completed",toolName:"Bash",input:{command:"check "+i},toolCallId:"t"+i,output}];
        if(i%10===0)parts.push({type:"tool",status:"completed",toolName:"Edit",input:{file_path:"test.ts"},
          toolCallId:"e"+i,resultDisplay:{kind:"file_diff",filePath:"test.ts",structuredPatch:[
            {lines:["-const x=0;","+const x="+i+";"],newLines:1,oldLines:1,newStart:1,oldStart:1}]}});
        parts.push({type:"text",text:"### Result "+i+"\\n\\nChecked **outputs** and 中文表格。"});
        messages.push({id:"a"+i,role:"agent",content:"",parts});
      }
      result={...result,restoredMessages:messages,response:""};
    }
    """ + hook, 1)
    tui.write_text(js, "utf8")


def run(exe, env, work, scratch, start, stop, session_ids):
    if "unwindowed" in sys.argv:
        env["ZCODE_TUI_VISIBLE_MESSAGES"] = "0"
    modules = next((scratch / "zcode/Cache/sea-assets").glob("*/*/*/node_modules"))
    instrument(modules)
    subprocess.run([exe, "-p", "seed"], env=env, cwd=work, capture_output=True,
                   creationflags=subprocess.CREATE_NO_WINDOW, check=True, timeout=120)
    session = session_ids[0]
    assert session
    metrics = Path(env["QA_PROFILE"])
    c = start()
    def sample(label, key=None):
        if key:
            c.send(key)
            time.sleep(.8)
        pos = metrics.stat().st_size if metrics.exists() else 0
        c.send("\ue007")
        assert c.wait(lambda: metrics.exists() and metrics.stat().st_size > pos, 15), label
        row = json.loads(metrics.read_text().splitlines()[-1])
        print(label, row, flush=True)
        return row
    try:
        sample("empty")
        c.enter("/resume sess_" + session, "Result 124")
        time.sleep(3)
        prev = sample("resume")
        if "baseline" in sys.argv or "unwindowed" in sys.argv:
            assert prev["children"] == 250
        else:
            assert prev["children"] == 21
            for n in (41,61,81):
                row = sample("home", "\ue004")
                assert row["children"] == n and row["top"] == row["height"] - prev["height"], (prev,row)
                prev = row
            end = sample("end", "\ue005")
            assert end["children"] == 21 and end["top"] == end["height"]-end["viewport"], end
            wheel = sample("wheel", "\ue001"*100)
            assert wheel["children"] == 41 and wheel["top"] == wheel["height"]-end["height"]
            print("PASS /resume, anchored prepend, End and wheel", flush=True)
    finally:
        stop(c)
