import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { collectSeaTuiAssets, seaTuiAssetPrefix } from "../scripts/sea-tui-assets.mjs";

// Inspect the actual PE import descriptors. The string "node.dll" also occurs
// in the GetProcAddress fallback, which does not create a loader dependency.
function imports(pe) {
  const file = pe.readUInt32LE(0x3c);
  assert.equal(pe.readUInt32LE(file), 0x4550);
  assert.equal(pe.readUInt16LE(file + 4), 0x8664);
  const optional = file + 24;
  assert.equal(pe.readUInt16LE(optional), 0x20b);
  const sections = optional + pe.readUInt16LE(file + 20);
  function offset(rva) {
    for (let i = 0; i < pe.readUInt16LE(file + 6); i++) {
      const s = sections + 40 * i;
      const delta = rva - pe.readUInt32LE(s + 12);
      if (delta >= 0 && delta < pe.readUInt32LE(s + 16)) return pe.readUInt32LE(s + 20) + delta;
    }
    assert.fail("Invalid PE RVA " + rva);
  }
  const names = [];
  for (let d = offset(pe.readUInt32LE(optional + 120)); pe.readUInt32LE(d + 12); d += 20) {
    const start = offset(pe.readUInt32LE(d + 12));
    names.push(pe.toString("ascii", start, pe.indexOf(0, start)).toLowerCase());
  }
  return names;
}

test(
  "Windows SEA ships a host-independent unsafe-pointer addon",
  {
    skip: process.platform !== "win32" || process.arch !== "x64",
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "sea-native-"));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
    const { assets, manifest } = await collectSeaTuiAssets({
      root: resolve(import.meta.dirname, "../../.."),
      target: "win-x64",
      stagingDirectory: join(dir, "assets"),
    });
    const path = "node_modules/unsafe-pointer/prebuilds/win32-x64/unsafe-pointer.node";
    const addon = assets[seaTuiAssetPrefix + path];
    const bytes = await readFile(addon);
    assert.equal(
      manifest.files.find((f) => f.path === path)?.sha256,
      createHash("sha256").update(bytes).digest("hex"),
    );
    assert.ok(assets[seaTuiAssetPrefix + "node_modules/koffi/build/koffi/win32_x64/koffi.node"]);
    await t.test("no static Node PE imports", () => {
      const dlls = imports(bytes);
      assert.ok(dlls.includes("kernel32.dll"));
      assert.ok(!dlls.includes("node.exe") && !dlls.includes("node.dll"), dlls.join(", "));
    });
    await t.test("all four native methods work under a renamed executable", async () => {
      const host = join(dir, "renamed-host.exe");
      await copyFile(process.execPath, host);
      const check = [
        'const assert = require("node:assert/strict");',
        "const api = require(process.argv[1]);",
        "assert.equal(api.startConsoleOutput(), 0, 'redirected stdout must pass through');",
        "assert.equal(api.stopConsoleOutput(), 0);",
        "const buf = Buffer.from([65, 66, 0]);",
        "const ptr = api.unsafeBigIntPointerOf(buf);",
        "assert.equal(api.unsafePointerOf(buf), Number(ptr));",
        "assert.equal(api.unsafeCountNonNullBytes(ptr, 3), 2);",
        "assert.equal(api.unsafeCountNonNullBytes(ptr, 1), -1);",
        "assert.equal(new Uint8Array(api.unsafeArrayBufferAt(ptr, 1, 1))[0], buf[1]);",
        "assert.throws(() => api.unsafeArrayBufferAt(ptr, 0, 2 ** 64), RangeError);",
      ].join("\n");
      const result = spawnSync(host, ["-e", check, addon], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 30000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
    });
  },
);
