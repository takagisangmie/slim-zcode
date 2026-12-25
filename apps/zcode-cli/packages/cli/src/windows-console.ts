import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import * as sea from "node:sea";
import type * as Koffi from "koffi";

// Avoid loading thousands of OpenTUI assets for one-shot CLI invocations.
let consoleFfi: Promise<Pick<typeof Koffi, "load">> | undefined;

export function loadConsoleFfi(): Promise<Pick<typeof Koffi, "load">> {
  return (consoleFfi ??= loadNativeLibrary());
}

async function loadNativeLibrary(): Promise<Pick<typeof Koffi, "load">> {
  if (!sea.isSea()) return (await import("koffi")).default;
  const bytes = Buffer.from(
    sea.getRawAsset(
      "zcode-tui-runtime/node_modules/koffi/build/koffi/win32_" + process.arch + "/koffi.node",
    ),
  );
  const base = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const dir = join(base, "zcode", "Cache", "console");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const file = join(dir, hash + ".node");
  const current = () => {
    try {
      return readFileSync(file).equals(bytes);
    } catch {
      return false;
    }
  };
  if (!current()) {
    mkdirSync(dir, { recursive: true });
    const temp = file + "." + process.pid + ".tmp";
    try {
      writeFileSync(temp, bytes);
      renameSync(temp, file);
    } catch (error) {
      if (!current()) throw error;
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return createRequire(process.execPath)(file);
}

export async function setupWindowsConsole(tui: boolean): Promise<void> {
  if (!process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY) return;
  if (tui) {
    // ConPTY can display Kitty's APC query as literal text. Leaving OpenTUI's
    // alternate screen on legacy conhost can disconnect the parent console.
    // Windows Terminal has its own scrollback. Isolate the TUI from it.
    process.env.OPENTUI_GRAPHICS ??= "false";
    process.env.OTUI_USE_ALTERNATE_SCREEN ??= process.env.WT_SESSION ? "true" : "false";
  }
  const ffi = await loadConsoleFfi();
  const kernel = ffi.load("kernel32.dll");
  const getInput = kernel.func("uint32_t __stdcall GetConsoleCP()");
  const getOutput = kernel.func("uint32_t __stdcall GetConsoleOutputCP()");
  const setInput = kernel.func("int __stdcall SetConsoleCP(uint32_t)");
  const setOutput = kernel.func("int __stdcall SetConsoleOutputCP(uint32_t)");
  const handle = kernel.func("void * __stdcall GetStdHandle(int32_t)");
  const getMode = kernel.func("int __stdcall GetConsoleMode(void *, uint32_t *)");
  const setMode = kernel.func("int __stdcall SetConsoleMode(void *, uint32_t)");
  const input = getInput();
  const output = getOutput();
  const modes = new Map<unknown, number>();
  const utf8 = 65001;
  const virtualTerminalProcessing = 4;
  const restore = () => {
    if (input && input !== utf8 && getInput() === utf8) setInput(input);
    if (output && output !== utf8 && getOutput() === utf8) setOutput(output);
    for (const [h, mode] of modes) setMode(h, mode);
  };
  process.once("exit", restore);
  // Before the regular CLI/TUI shutdown handlers are registered, signals
  // would otherwise bypass Node's synchronous exit listeners.
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    process.on(signal, () => {
      if (process.listenerCount(signal) === 1) process.exit(code);
    });
  }
  if (input && input !== utf8) setInput(utf8);
  if (output && output !== utf8) setOutput(utf8);
  for (const id of [-10, -11, -12]) {
    const h = handle(id);
    const mode = new Uint32Array(1);
    if (h && getMode(h, mode)) modes.set(h, mode[0]!);
  }
  // Only enable VT output. Node's raw stdin already translates native key
  // events and IME input, and owns ENABLE_VIRTUAL_TERMINAL_INPUT.
  const stdout = handle(-11);
  const mode = new Uint32Array(1);
  if (stdout && getMode(stdout, mode)) setMode(stdout, mode[0]! | virtualTerminalProcessing);
}
