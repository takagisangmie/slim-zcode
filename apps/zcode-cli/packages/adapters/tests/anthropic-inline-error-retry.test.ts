import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runWithModelInvocationContext,
  type ModelNetworkStatusEvent,
  type ModelStreamEvent,
} from "@zcode/contracts";
import {
  createRegistryModelConfig,
  createRegistryProviderConfig,
  parseModelConfig,
  parseProviderConfig,
} from "@zcode/provider";
import { AiSdkModelAdapter } from "../src/model/runner.js";
import { createTestModelProperties } from "./test-model-format.js";

const start = {
  type: "message_start",
  message: {
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    model: "fixture",
    content: [],
    stop_reason: null,
    usage: { input_tokens: 10, output_tokens: 0 },
  },
};
const textStart = {
  type: "content_block_start",
  index: 0,
  content_block: { type: "text", text: "" },
};
const partialTool = [
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "discard", name: "Write", input: {} },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"file_path":"discard.txt"' },
  },
];
const success = [
  start,
  textStart,
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
];
function errorFrame(type: string, code?: string) {
  return { type: "error", error: { type, message: "Injected fault", code } };
}

// Stub only HTTP. The SSE decoder, provider business-error filter, SDK and retry loop are real.
function fixture(failures: { type: string }[][]) {
  const requests: { stream: boolean; messages: unknown }[] = [];
  const status: ModelNetworkStatusEvent[] = [];
  const visible: ModelStreamEvent[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const frames = failures[requests.length] ?? success;
    requests.push(await new Request(input, init).json());
    return new Response(
      frames
        .map((frame) => "event: " + frame.type + "\ndata: " + JSON.stringify(frame) + "\n\n")
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const provider = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "fixture-key" },
      api: { type: "anthropic-messages", baseUrl: "https://retry.invalid/v1" },
    }),
  );
  const config = createRegistryModelConfig(
    parseModelConfig({
      enabled: true,
      properties: createTestModelProperties(),
      optionSpecs: {
        reasoningLevel: { values: ["disabled"], map: "{}" },
        maxOutputTokens: { max: 32000, map: '{"max_tokens": maxOutputTokens}' },
      },
    }),
  );
  if (!provider.ok || !config.ok) throw new Error("Invalid model fixture");
  const model = new AiSdkModelAdapter({
    env: {},
    retry: { maxAttempts: 3, baseDelayMs: 2, maxDelayMs: 4, jitter: false },
  }).createModel({
    providerId: "test",
    modelId: "fixture",
    providerConfig: provider.config,
    modelConfig: config.config,
    options: { maxOutputTokens: 32000, reasoningLevel: "disabled" },
  });
  async function read() {
    const stream = runWithModelInvocationContext(
      {
        statusSink: { publish: (event) => void status.push(event) },
      },
      () => model.streamText({ messages: [{ role: "user", content: "Hello" }] }),
    );
    for await (const event of stream) visible.push(event);
  }
  return { read, requests, status, visible };
}

afterEach(() => vi.unstubAllGlobals());
describe("Anthropic inline SSE failures", () => {
  it.each([
    ["api_error", "server_error"],
    ["server_error", "server_error"],
    ["internal_error", "server_error"],
    ["overloaded_error", "provider_overloaded"],
    ["rate_limit_error", "rate_limited"],
  ])("retries HTTP 200 %s before visible output", async (type, reason) => {
    const run = fixture([[start, textStart, errorFrame(type)]]);
    await run.read();
    expect(run.requests.map((r) => r.stream)).toEqual([true, true]);
    expect(run.requests[1]?.messages).toEqual(run.requests[0]?.messages);
    expect(run.status.find((e) => e.type === "model_retry_scheduled")).toMatchObject({ reason });
    expect(run.visible.filter((e) => e.type === "text_delta")).toMatchObject([{ text: "ok" }]);
  });

  it.each(["invalid_request_error", "authentication_error", "permission_error", "unknown_error"])(
    "does not replay %s",
    async (type) => {
      const run = fixture([[start, textStart, errorFrame(type)]]);
      await expect(run.read()).rejects.toMatchObject({ context: { retryable: false } });
      expect(run.requests).toHaveLength(1);
    },
  );

  it("honors specific terminal business codes over the generic type", async () => {
    const run = fixture([[start, textStart, errorFrame("api_error", "insufficient_quota")]]);
    await expect(run.read()).rejects.toMatchObject({ context: { retryable: false } });
    expect(run.requests).toHaveLength(1);
  });

  it("bounds repeated faults and doubles the delay without leaking partial tool input", async () => {
    const run = fixture(Array(3).fill([start, ...partialTool, errorFrame("api_error")]));
    await expect(run.read()).rejects.toThrow();
    expect(run.requests.map((r) => r.stream)).toEqual([true, true, true]);
    expect(run.status.filter((e) => e.type === "model_retry_scheduled")).toMatchObject([
      { delayMs: 2 },
      { delayMs: 4 },
    ]);
    expect(run.visible).toEqual([]);
  });

  it("retries a truncated tool stream without publishing a call", async () => {
    const run = fixture([
      [start, ...partialTool],
      [start, ...partialTool],
    ]);
    await run.read();
    expect(run.requests).toHaveLength(3);
    expect(run.visible.some((e) => e.type.startsWith("tool"))).toBe(false);
  });
});
