import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createModelRequestAttributionHeaders } from "../src/model/runner-attribution.js";
import { TestAiSdkModelAdapter, TestProviderConfigFixture } from "./test-provider-config.js";
import { executeAdapterGenerateText, executeAdapterStreamText } from "./test-adapter-model.js";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const protocols = [
  ["anthropic", "/v1/messages"],
  ["openai-compatible", "/v1/chat/completions"],
  ["openai", "/v1/responses"],
] as const;

describe("slim direct provider session IDs", () => {
  it.each([
    undefined,
    "",
    " ",
    "null",
    "undefined",
    "NULL",
    "sess_null",
    "sess_",
    "会话",
    "x\n",
    "x\ry",
    "x\t",
    "a\0b",
    "a\x7fb",
    "a".repeat(257),
  ])("replaces unusable ID %j with a stable scope-local UUID", (sessionId) => {
    const context = { sessionId: sessionId as never };
    const first = createModelRequestAttributionHeaders(context);
    expect(first).toEqual({ "x-session-id": expect.stringMatching(uuid) });
    expect(createModelRequestAttributionHeaders(context)).toEqual(first);
    expect(createModelRequestAttributionHeaders({ ...context })).not.toEqual(first);
  });

  it.each(["a", "hi there", "a".repeat(256), "123-!@#$%"])("accepts printable ID %s", (id) => {
    expect(createModelRequestAttributionHeaders({ sessionId: ("sess_" + id) as never })).toEqual({
      "x-session-id": id,
    });
  });

  it.each(protocols)(
    "sends only session attribution over %s HTTP",
    async (kind, path) => {
      const seen: { url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
      const server = createServer(async (req, res) => {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) body += chunk;
        seen.push({ url: req.url, headers: req.headers, body });
        // Force a retry, then stop at the provider boundary for each logical call.
        res.writeHead(seen.length % 2 ? 503 : 400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "captured" },
          }),
        );
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const registry = new TestProviderConfigFixture({
          env: {},
          defaultHeaders: {
            "X-Session-ID": "default",
            "X-ZCode-Trace-ID": "old",
            "HTTP-Referer": "stale",
          },
          providers: {
            fixture: {
              kind,
              apiKey: "local-test",
              baseURL: "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1",
              headers: {
                "X-SESSION-ID": "stale",
                "X-Query-Id": "stale",
                "X-Zcode-Anomaly-Guard": "stale",
                "X-Static-Marker": "kept",
              },
            },
          },
        });
        const adapter = new TestAiSdkModelAdapter({
          registry,
          retry: { baseDelayMs: 0, maxDelayMs: 0, jitter: false, maxAttempts: 2 },
        });
        const base = {
          providerId: "fixture" as never,
          modelId: "model-a" as never,
          messages: [{ role: "user" as const, content: "hello" }],
        };
        for (const [sessionId, querySource] of [
          ["sess_one", "main_turn"],
          ["sess_one", "compact"],
          ["sess_two", "main_turn"],
          ["sess_one", "main_turn"],
        ] as const) {
          const request = {
            ...base,
            metadata: { sessionId, querySource, traceId: "skip", queryId: "skip" },
          };
          const run = async () => {
            if (querySource === "compact")
              return await executeAdapterGenerateText(adapter, request);
            for await (const _ of executeAdapterStreamText(adapter, request)) {
              /* drain */
            }
          };
          await expect(run()).rejects.toThrow();
        }
        expect(seen.map((r) => r.headers["x-session-id"])).toEqual([
          "one",
          "one",
          "one",
          "one",
          "two",
          "two",
          "one",
          "one",
        ]);
        const standalone = () =>
          adapter.createModel({
            providerId: base.providerId,
            modelId: base.modelId,
            options: { maxOutputTokens: 1024 },
          });
        const first = standalone();
        for (const model of [first, first, standalone()]) {
          await expect(model.generateText({ messages: base.messages })).rejects.toThrow();
        }
        const ids = seen.slice(8).map((r) => r.headers["x-session-id"]);
        expect(ids).toHaveLength(6);
        expect(ids[0]).toMatch(uuid);
        expect(ids[4]).toMatch(uuid);
        expect(ids).toEqual([ids[0], ids[0], ids[0], ids[0], ids[4], ids[4]]);
        expect(ids[4]).not.toEqual(ids[0]);
        for (const request of seen) {
          expect(request.url?.split("?")[0]).toBe(path);
          expect(request.headers["x-static-marker"]).toBe("kept");
          expect(
            Object.keys(request.headers).filter((k) =>
              /^(x-zcode-|x-query-id|x-request-id|x-device|http-referer|x-openrouter-)/i.test(k),
            ),
          ).toEqual([]);
          expect(request.body).not.toMatch(/"(deviceMid|device_id|user_id|account_uuid)"/);
        }
      } finally {
        server.close();
        server.closeAllConnections();
      }
    },
    90000,
  );
});
