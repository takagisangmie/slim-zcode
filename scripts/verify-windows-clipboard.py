"""Real CF_UNICODETEXT tests on a private Windows window station, never the user's clipboard.
Run with python -B scripts/verify-windows-clipboard.py after pnpm install.
"""
import ctypes as c
import ctypes.wintypes as w
import json
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


root = Path(__file__).resolve().parents[1]
cli = root / "apps/zcode-cli/packages/cli"
user = c.WinDLL("user32",use_last_error=True)
kernel = c.WinDLL("kernel32",use_last_error=True)
for fn in (user.CreateWindowStationW, user.CreateDesktopW, user.GetProcessWindowStation,
           user.GetClipboardData, kernel.GlobalLock, kernel.GetStdHandle):
    fn.restype = w.HANDLE
station = ""
expected = "我查看了 runs/ 下的 207 份 report.json……98-APK 全量 Campaign（v1.1.0/v1.2.0） 2,354 原始 → 1,792 去重 findings"


class Process(c.Structure):
    _fields_ = [("proc",w.HANDLE), ("thread",w.HANDLE), ("pid",w.DWORD), ("tid",w.DWORD)]


class Startup(c.Structure):
    _fields_ = [("cb",w.DWORD), ("reserved",w.LPWSTR), ("desktop",w.LPWSTR), ("title",w.LPWSTR),
                ("padding",w.DWORD*7), ("flags",w.DWORD), ("show",w.WORD), ("reserved2",w.WORD),
                ("reserved3",w.HANDLE), ("stdin",w.HANDLE), ("stdout",w.HANDLE), ("stderr",w.HANDLE)]


def check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())
    return ok


def run(cmd, stdin=b""):
    reader, writer = os.pipe()
    with os.fdopen(writer, "wb") as pipe:
        pipe.write(stdin)
    with os.fdopen(reader, "rb") as inp, tempfile.TemporaryFile(dir=tmp) as out:
        for f in (inp,out):
            os.set_inheritable(f.fileno(),True)
        si = Startup(cb=c.sizeof(Startup),desktop=station+"\\Default",flags=0x100,
                     stdin=msvcrt.get_osfhandle(inp.fileno()),stdout=msvcrt.get_osfhandle(out.fileno()),
                     stderr=msvcrt.get_osfhandle(out.fileno()))
        pi = Process()
        check(kernel.CreateProcessW(None,c.create_unicode_buffer(subprocess.list2cmdline(cmd)),None,None,
                                    True,0,None,str(cli),c.byref(si),c.byref(pi)))
        kernel.CloseHandle(w.HANDLE(pi.thread))
        h=w.HANDLE(pi.proc)
        try:
            if kernel.WaitForSingleObject(h,30000):
                kernel.TerminateProcess(h,1)
                raise TimeoutError(cmd[0])
            code=w.DWORD()
            check(kernel.GetExitCodeProcess(h,c.byref(code)))
            out.seek(0)
            result=out.read()
            if code.value:
                raise RuntimeError(result.decode("utf8","replace"))
            return result
        finally:
            kernel.CloseHandle(h)


def read():
    check(user.OpenClipboard(None))
    try:
        handle=w.HANDLE(check(user.GetClipboardData(13)))
        ptr=check(kernel.GlobalLock(handle))
        try:
            return c.wstring_at(ptr)
        finally:
            kernel.GlobalUnlock(handle)
    finally:
        user.CloseClipboard()


def test():
    name=c.create_unicode_buffer(256)
    size=w.DWORD()
    check(user.GetUserObjectInformationW(w.HANDLE(user.GetProcessWindowStation()),2,name,c.sizeof(name),c.byref(size)))
    assert name.value==station
    print("Private station verified, ACP",kernel.GetACP(),"console CP",kernel.GetConsoleCP(),flush=True)
    assert kernel.GetACP() == kernel.GetConsoleCP() == 936, "Run on an unmodified CP936 console"
    code="""
import {createNodeClipboardTextWriter as writer} from './src/clipboard-text.ts';
import {writeWindowsClipboard} from './src/windows-clipboard.ts';
import {createSelectionCopyHandler} from '../tui/src/app-copy.ts';
const text = process.argv[1];
let cleared = false;
const copy = createSelectionCopyHandler({
  getSelectionText:()=>text, clearSelection:()=>{cleared=true},
  writeClipboardText:writer({runCommand:async()=>{throw Error("unexpected subprocess")}})
});
const result=await copy();
if (result.kind!=="copied" || !cleared) throw Error(JSON.stringify(result));
const t=performance.now();
for(let i=0;i<20;i++) if(!await writeWindowsClipboard(text)) throw Error("CF_UNICODETEXT failed");
const mean=(performance.now()-t)/20;
await writer({writeWindowsText:async()=>false,runCommand:async(file,args,{input})=>{
    console.log(JSON.stringify({file,args,input,mean}));return {exitCode:0};
}})(text);
"""
    info=json.loads(run([shutil.which("node"),"--import","tsx","--input-type=module","-e",code,expected]))
    assert read().encode("utf8")==expected.encode("utf8")
    print("Native and mouse selection exact",len(expected.encode("utf8")),"bytes, mean ms",round(info["mean"],3),flush=True)
    assert info["input"]==expected and info["file"]=="powershell.exe"
    cmd=[shutil.which("powershell.exe"),*info["args"]]
    run([*cmd[:-1],"Set-Clipboard -Value ([Console]::In.ReadToEnd())"],expected.encode("utf8"))
    assert read() != expected, "Legacy Windows PowerShell did not reproduce the encoding error"
    print("Legacy stdin mismatch reproduced",flush=True)
    run(cmd,expected.encode("utf8"))
    assert read().encode("utf8")==expected.encode("utf8")
    print("PASS: PowerShell fallback exact",flush=True)


if __name__=="__main__":
    (root/".build").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root/".build") as tmp:
        for k in ("TMP","TEMP","TMPDIR"):
            os.environ[k]=tmp
        winsta=w.HANDLE(check(user.CreateWindowStationW(None,0,0x37f,None)))
        name=c.create_unicode_buffer(256)
        check(user.GetUserObjectInformationW(winsta,2,name,c.sizeof(name),None))
        station=name.value
        if not station.startswith("Service-"):
            raise RuntimeError("No isolated clipboard available")
        check(user.SetProcessWindowStation(winsta))
        desktop=w.HANDLE(check(user.CreateDesktopW("Default",None,None,0,0x1ff,None)))
        check(user.SetThreadDesktop(desktop))
        test()

