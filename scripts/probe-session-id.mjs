/** Live loopback test of three direct protocols, including a fresh process resuming a session. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const bin = resolve(import.meta.dirname, "../bin");
const exe = resolve(process.argv[2] ?? join(bin, "slim-zcode.exe"));
const scratch = await mkdtemp(join(bin, "id-probe-"));
const env = {};
for (const k of [
  "PATH",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "WINDIR",
  "ProgramFiles",
  "OS",
  "PROCESSOR_ARCHITECTURE",
]) {
  if (process.env[k]) env[k] = process.env[k];
}
for (const k of [
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
])
  env[k] = scratch;
env.NO_PROXY = "localhost,127.0.0.1";
const requests = [];
const reply = "SESSION_OK";
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const { model } = body;
  const path = req.url.split("?")[0];
  const id = req.headers["x-session-id"];
  requests.push({ path, id, headers: req.headers, body });
  if (!id) {
    res
      .writeHead(400, { "content-type": "application/json" })
      .end(
        JSON.stringify({
          error: { message: "session_id_required", type: "invalid_request_error" },
        }),
      );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  function send(data) {
    if (data.type) res.write("event: " + data.type + "\n");
    res.write("data: " + JSON.stringify(data) + "\n\n");
  }
  const usage = { input_tokens: 10, output_tokens: 2 };
  if (path === "/v1/messages") {
    send({
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        usage,
      },
    });
    send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } });
    send({ type: "content_block_stop", index: 0 });
    send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
    send({ type: "message_stop" });
  } else if (path === "/v1/chat/completions") {
    const base = { id: "chatcmpl_a", object: "chat.completion.chunk", created: 1, model };
    send({
      ...base,
      choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }],
    });
    send({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });
    res.write("data: [DONE]\n\n");
  } else {
    const item = { type: "message", id: "msg_1" };
    send({ type: "response.created", response: { id: "resp_1", created_at: 1, model } });
    send({ type: "response.output_item.added", output_index: 0, item });
    send({ type: "response.output_text.delta", item_id: item.id, delta: reply });
    send({ type: "response.output_item.done", output_index: 0, item });
    send({ type: "response.completed", response: { usage } });
  }
  res.end();
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "http://127.0.0.1:" + server.address().port + "/v1";
  const ids = new Set();
  for (const [provider, model, path] of [
    ["anthropic", "claude-sonnet-4-6", "/v1/messages"],
    ["openai", "gpt-4o", "/v1/chat/completions"],
    ["responses", "gpt-4o", "/v1/responses"],
  ]) {
    const cwd = join(scratch, provider);
    await mkdir(join(cwd, ".git"), { recursive: true });
    async function run(...args) {
      const index = requests.length;
      const { stdout } = await promisify(execFile)(
        exe,
        [
          "-provider",
          provider,
          "-base-url",
          endpoint,
          "-api-key",
          "local-only",
          "-m",
          model,
          ...args,
          "-p",
          "hello",
        ],
        {
          env,
          cwd,
          windowsHide: true,
          timeout: 240000,
        },
      );
      assert.match(stdout, /SESSION_OK/);
      const seen = requests.slice(index);
      assert.equal(seen.length, 1);
      const req = seen[0];
      assert.equal(req.path, path);
      assert.equal(req.body.stream, true);
      assert.match(req.id, /^[0-9a-f-]{36}$/);
      assert.deepEqual(
        Object.keys(req.headers).filter((k) =>
          /^(x-zcode-|x-query-id|x-request-id|x-device-|http-referer|x-openrouter-)/.test(k),
        ),
        [],
      );
      assert.doesNotMatch(
        JSON.stringify(req.body),
        /"(device_id|deviceMid|account_uuid|user_id)":/,
      );
      console.log(path, args.length ? "resumed" : "new", req.id);
      return req.id;
    }
    const id = await run();
    assert.equal(await run("--resume", "sess_" + id), id);
    const fresh = await run();
    assert.notEqual(fresh, id);
    ids.add(id);
    ids.add(fresh);
  }
  assert.equal(ids.size, 6);
  console.log("PASS: 9 requests on 3 endpoints, 6 conversations, 3 cross-process resumes.");
} finally {
  server.close();
  server.closeAllConnections();
  await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
