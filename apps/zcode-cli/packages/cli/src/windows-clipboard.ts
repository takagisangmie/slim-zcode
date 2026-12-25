import { loadConsoleFfi } from "./windows-console.js";

const CF_UNICODETEXT = 13;
const GMEM_MOVEABLE = 0x0002;
const HWND_MESSAGE = BigInt.asUintN(64, -3n);

async function bindClipboard() {
  const ffi = await loadConsoleFfi();
  const kernel = ffi.load("kernel32.dll");
  const user = ffi.load("user32.dll");
  return {
    alloc: kernel.func("void * __stdcall GlobalAlloc(uint32_t, size_t)"),
    lock: kernel.func("void * __stdcall GlobalLock(void *)"),
    unlock: kernel.func("int __stdcall GlobalUnlock(void *)"),
    free: kernel.func("void * __stdcall GlobalFree(void *)"),
    copy: kernel.func("void __stdcall RtlMoveMemory(void *, const void *, size_t)"),
    create: user.func("void * __stdcall CreateWindowExW(uint32_t, const char16_t *, const char16_t *, uint32_t, int, int, int, int, void *, void *, void *, void *)"),
    destroy: user.func("int __stdcall DestroyWindow(void *)"),
    open: user.func("int __stdcall OpenClipboard(void *)"),
    empty: user.func("int __stdcall EmptyClipboard()"),
    set: user.func("void * __stdcall SetClipboardData(uint32_t, void *)"),
    close: user.func("int __stdcall CloseClipboard()"),
  };
}

let bindings: ReturnType<typeof bindClipboard> | undefined;

export async function writeWindowsClipboard(text: string): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const api = await (bindings ??= bindClipboard());
    const bytes = Buffer.from(text + "\0", "utf16le");
    const memory = api.alloc(GMEM_MOVEABLE, bytes.length);
    if (!memory) return false;
    let transferred = false;
    try {
      const ptr = api.lock(memory);
      if (!ptr) return false;
      try {
        api.copy(ptr, bytes, bytes.length);
      } finally {
        api.unlock(memory);
      }

      // EmptyClipboard needs an owner. A message-only window has no UI and
      // works even when the console host lives in a different process.
      const owner = api.create(0, "STATIC", null, 0, 0, 0, 0, 0, HWND_MESSAGE, null, null, null);
      if (!owner) return false;
      try {
        if (!api.open(owner)) return false;
        try {
          if (!api.empty()) return false;
          transferred = Boolean(api.set(CF_UNICODETEXT, memory));
          return transferred;
        } finally {
          api.close();
        }
      } finally {
        api.destroy(owner);
      }
    } finally {
      // Windows owns this handle from the moment SetClipboardData succeeds.
      if (!transferred) api.free(memory);
    }
  } catch {
    return false;
  }
}
