// Offline Windows SEA smoke test. Run with Node 24 from the slim-zcode checkout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const bin = resolve(import.meta.dirname, "../bin");
const exe = resolve(process.argv[2] ?? join(bin, "slim-zcode.exe"));
const scratch = await mkdtemp(join(bin, "sse-probe-"));
const work = join(scratch, "work");
const model = "deepseek/deepseek-v4.1-flash";
const requests = [];
const sessionIds = new Set();
const sequence = [
  "429",
  "502",
  "tcp-reset",
  "529",
  "api_error",
  "overloaded_error",
  "write",
  "done",
];

function send(res, type, fields = {}) {
  res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n");
}

function begin(res) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  send(res, "message_start", {
    message: {
      id: "msg_" + requests.length,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 0 },
    },
  });
}

function writeTool(res, id, filename) {
  send(res, "content_block_start", {
    index: 0,
    content_block: { type: "tool_use", id, name: "Write", input: {} },
  });
  // Even a parseable JSON fragment must not execute before content_block_stop.
  send(res, "content_block_delta", {
    index: 0,
    delta: {
      type: "input_json_delta",
      partial_json: JSON.stringify({ file_path: join(work, filename), content: "one write" }),
    },
  });
}

async function respond(req, res) {
  if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks));
  sessionIds.add(req.headers["x-session-id"]);
  assert.ok(!Object.keys(req.headers).some(name => name.startsWith("x-zcode-")));
  assert.equal(request.metadata?.user_id, undefined);
  const step = sequence[requests.length];
  requests.push(request);
  console.log(requests.length, step, "stream =", request.stream);
  if (step === "429" || step === "529") {
    const type = step === "429" ? "rate_limit_error" : "overloaded_error";
    res.writeHead(Number(step), { "content-type": "application/json", "retry-after": "1" });
    res.end(JSON.stringify({ type: "error", error: { type, message: "Injected " + type } }));
    return;
  }
  if (step === "502") {
    res.writeHead(502, { "content-type": "text/html" }).end("<html>Bad Gateway</html>");
    return;
  }
  if (!step) {
    res
      .writeHead(400, { "content-type": "application/json" })
      .end('{"error":{"type":"invalid_request_error","message":"Unexpected request"}}');
    return;
  }
  begin(res);
  if (step === "tcp-reset" || step === "overloaded_error") {
    writeTool(res, "discard_" + requests.length, "discarded.txt");
    await delay(100);
    if (step === "tcp-reset") {
      res.destroy();
      return;
    }
    send(res, "error", { error: { type: step, message: "Injected overload after tool input" } });
    res.end();
    return;
  }
  if (step === "write") {
    writeTool(res, "only_write", "completed.txt");
  } else {
    send(res, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    if (step === "api_error") {
      send(res, "error", {
        error: { type: step, message: "Injected transient mid-stream api_error" },
      });
      res.end();
      return;
    }
    send(res, "content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: "D3_RECOVERED" },
    });
  }
  send(res, "content_block_stop", { index: 0 });
  send(res, "message_delta", {
    delta: { stop_reason: step === "write" ? "tool_use" : "end_turn", stop_sequence: null },
    usage: { output_tokens: 8 },
  });
  send(res, "message_stop");
  res.end();
}

const server = createServer((req, res) => {
  respond(req, res).catch((err) => {
    console.error(err);
    res.destroy();
  });
});
try {
  await mkdir(join(work, ".git"), { recursive: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = {};
  for (const k of [
    "PATH",
    "SystemRoot",
    "ComSpec",
    "PATHEXT",
    "WINDIR",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "OS",
    "PROCESSOR_ARCHITECTURE",
    "LANG",
  ]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  for (const k of [
    "USERPROFILE",
    "HOME",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
  ])
    env[k] = scratch;
  Object.assign(env, {
    ANTHROPIC_API_KEY: "local-test-only",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
    ANTHROPIC_MODEL: model,
    NO_PROXY: "127.0.0.1,localhost",
    ZCODE_MODEL_RETRY_BASE_DELAY_MS: "20",
    ZCODE_MODEL_RETRY_MAX_DELAY_MS: "150",
    ZCODE_MODEL_RETRY_MAX_RETRIES: "6",
  });
  const child = spawn(
    exe,
    [
      "-p",
      "Write completed.txt and confirm.",
      "-provider",
      "anthropic",
      "-mode",
      "bypass",
      "-context-window",
      "500000",
      "-max-tokens",
      "131072",
      "-output-format",
      "stream-json",
    ],
    { cwd: work, env, windowsHide: true, timeout: 240000, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stderr.on("data", (b) => (stderr = (stderr + b).slice(-1200)));
  const [code] = await once(child, "close");
  console.log("exit_code =", code);
  assert.equal(code, 0, stderr || stdout.slice(-900));
  assert.equal(requests.length, sequence.length);
  assert.equal(sessionIds.size, 1);
  assert.match([...sessionIds][0], /^[a-f0-9-]{36}$/);
  assert.ok(requests.every((r) => r.stream === true));
  for (const r of requests.slice(1, -1)) assert.deepEqual(r.messages, requests[0].messages);
  const blocks = requests.at(-1).messages.flatMap((m) => m.content);
  assert.deepEqual(
    blocks.filter((b) => b.type === "tool_use").map((b) => b.id),
    ["only_write"],
  );
  const results = blocks.filter((b) => b.type === "tool_result");
  assert.equal(results.length, 1);
  assert.equal(results[0].tool_use_id, "only_write");
  assert.ok(!results[0].is_error);
  assert.equal(await readFile(join(work, "completed.txt"), "utf8"), "one write");
  assert.ok(!(await readdir(work)).includes("discarded.txt"));
  assert.match(stdout, /D3_RECOVERED/);
  console.log(
    "PASS: six faults, seven identical prompts, one successful tool result, zero discarded writes.",
  );
} finally {
  server.close();
  await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
