import assert from "node:assert/strict";
import test from "node:test";
import { createNodeClipboardTextWriter } from "../src/clipboard-text.js";

const report = "我查看了 runs/ 下的 207 份 report.json……98-APK 全量 Campaign（v1.1.0/v1.2.0） 2,354 原始 → 1,792 去重 findings";

test("Windows Unicode clipboard success skips OSC and the fallback process", async () => {
  let copied = "";
  const stdout = createWriteStream();
  await createNodeClipboardTextWriter({
    platform: "win32", stdout,
    writeWindowsText: async (text) => { copied = text; return true; },
    runCommand: async () => assert.fail("unexpected subprocess"),
  })(report);
  assert.equal(copied, report);
  assert.equal(stdout.output(), "");
});

test("Windows clipboard fallback interprets piped input as UTF-8 before reading it", async () => {
  const writer = createNodeClipboardTextWriter({
    platform: "win32",
    writeWindowsText: async () => false,
    runCommand: async (file, args, { input }) => {
      assert.equal(file, "powershell.exe");
      assert.equal(input, report);
      assert.match(args.at(-1)!, /InputEncoding = .*UTF8Encoding.*; Set-Clipboard.*In.ReadToEnd/);
      return { exitCode: 0 };
    },
  });
  await writer(report);
});

type CapturedWriteStream = {
  output: () => string;
  write: (chunk: string) => boolean;
};

const createWriteStream = (): CapturedWriteStream => {
  let output = "";

  return {
    output: () => output,
    write: (chunk: string): boolean => {
      output += chunk;
      return true;
    },
  };
};

test("text clipboard writer emits OSC 52 and falls back to native commands", async () => {
  const stdout = createWriteStream();
  const attemptedCommands: string[] = [];
  const writer = createNodeClipboardTextWriter({
    platform: "linux",
    runCommand: async (file, _args, options) => {
      attemptedCommands.push(`${file}:${options.input}`);
      return { exitCode: -1 };
    },
    stdout,
  });

  await writer("hello");

  assert.equal(stdout.output(), "\x1b]52;c;aGVsbG8=\x07");
  assert.deepEqual(attemptedCommands, ["wl-copy:hello", "xclip:hello", "xsel:hello"]);
});

test("text clipboard writer can use native clipboard without stdout", async () => {
  let copiedInput = "";
  const writer = createNodeClipboardTextWriter({
    platform: "darwin",
    runCommand: async (file, args, options) => {
      assert.equal(file, "pbcopy");
      assert.deepEqual(args, []);
      copiedInput = options.input;
      return { exitCode: 0 };
    },
  });

  await writer("from native");

  assert.equal(copiedInput, "from native");
});
