import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";
import { describe, expect, it } from "vitest";
import type { ModelInputMessage } from "@zcode/contracts";
import { createAnthropicCompatFetch } from "../src/model/anthropic-stream-compat.js";
import { toAiSdkMessages } from "../src/model/transform.js";

const ephemeral = { type: "ephemeral" } as const;
type Block = { type: string; cache_control?: typeof ephemeral };
type Wire = { messages: { role: string; content: Block[] }[]; system: Block[] };

async function capture({
  calls = 10,
  model = "claude-sonnet-4-6",
  full = false,
  skipCacheWrite = false,
  previousTool = false,
  longTtl = false,
  priorMarker = false,
  text = "",
} = {}) {
  let body: Wire | undefined;
  const provider = createAnthropic({
    apiKey: "fixture",
    fetch: createAnthropicCompatFetch(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({
        id: "fixture",
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }),
  });
  const toolCalls = Array.from({ length: calls }, (_, i) => ({
    id: "call_" + i,
    name: "Read",
    input: { file_path: String(i) },
  }));
  const messages: ModelInputMessage[] = [
    { role: "system", content: "prefix", ...(full ? { cacheControl: ephemeral } : {}) },
    { role: "system", content: "stable", cacheControl: ephemeral },
    { role: "system", content: "dynamic", cacheControl: ephemeral },
    {
      role: "user",
      content: "read these files",
      ...(priorMarker ? { cacheControl: ephemeral } : {}),
    },
  ];
  if (previousTool) {
    messages.push(
      { role: "assistant", content: "", toolCalls: [{ id: "prior", name: "Read", input: {} }] },
      { role: "tool", toolCallId: "prior", toolName: "Read", content: "prior result" },
    );
  }
  messages.push({ role: "assistant", content: text, toolCalls });
  for (const call of toolCalls) {
    messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: call.id });
  }
  messages.at(-1)!.cacheControl = longTtl ? { ...ephemeral, ttl: "1h" } : ephemeral;
  if (skipCacheWrite) messages.push({ role: "user", content: "compact" });
  await generateText({
    model: provider(model),
    messages: toAiSdkMessages(messages, { providerKind: "anthropic" }),
    maxRetries: 0,
    allowSystemInMessages: true,
  });
  if (!body) throw new Error("missing request");
  return body;
}

describe("Claude 20-block cache lookback", () => {
  it.each([false, true])(
    "retains both turn boundaries at exactly 20 blocks (prior tool %s)",
    async (previousTool) => {
      const body = await capture({ previousTool });
      const prior = body.messages.at(-3)!.content.at(-1)!;
      expect(prior.type).toBe(previousTool ? "tool_result" : "text");
      expect(prior.cache_control).toEqual(ephemeral);
      expect(body.messages.at(-1)!.content.at(-1)!.cache_control).toEqual(ephemeral);
      expect(body.system.filter((b) => b.cache_control)).toHaveLength(2);
      expect(body.messages.flatMap((m) => m.content).filter((b) => b.cache_control)).toHaveLength(
        2,
      );
      const baseline = await capture({ previousTool, model: "deepseek/deepseek-v4.1-flash" });
      delete prior.cache_control;
      expect(body.messages).toEqual(baseline.messages);
    },
  );

  it("leaves an earlier custom message marker in place", async () => {
    const body = await capture({ calls: 11, priorMarker: true, previousTool: true });
    const marked = body.messages.flatMap((m) => m.content).filter((b) => b.cache_control);
    expect(marked.map((b) => b.type)).toEqual(["text", "tool_result"]);
    expect(body.messages.at(-3)!.content.at(-1)!.cache_control).toBeUndefined();
  });

  it.each([
    { calls: 9, text: "checking" },
    { calls: 11, model: "deepseek/deepseek-v4.1-flash" },
    { calls: 11, full: true },
    { calls: 11, skipCacheWrite: true },
    { calls: 11, longTtl: true },
  ])("preserves existing cache policy for %o", async (options) => {
    const body = await capture(options);
    const marked = body.messages.flatMap((m) => m.content).filter((b) => b.cache_control);
    expect(marked.map((b) => b.type)).toEqual(["tool_result"]);
  });
});
