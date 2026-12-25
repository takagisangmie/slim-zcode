import { expect, it } from "vitest";
import type { JsonObject } from "@zcode/model-option-map";
import { ModelMediaRecovery } from "../src/model/media-recovery.js";

const image = { type: "image", source: { data: "sensitive" }, cache_control: { type: "ephemeral" } };
const nested = { type: "tool_result", tool_use_id: "call-1", content: [image] };
const anthropic = { messages: [{ role: "user", content: [image, nested] }] };
const model = { providerId: "test", baseURL: "http://local", modelId: "test" };

async function run(key: typeof model, body: JsonObject, statuses: number[], commit = true,
  message = "invalid_request_error") {
  const recovery = new ModelMediaRecovery(key);
  const requests: JsonObject[] = [];
  const response = await recovery.send(body, async (next) => {
    requests.push(next);
    expect(statuses.length).toBeGreaterThan(0);
    return new Response(message, { status: statuses.shift() });
  }, (res) => res.clone().text());
  if (commit && response.ok) recovery.commit();
  expect(statuses).toHaveLength(0);
  return requests;
}

it("preserves user/tool input and caches only a completed fallback for this exact endpoint", async () => {
  const [original, fallback] = await run(model, anthropic, [400, 200]);
  expect(original).toBe(anthropic);
  expect(JSON.stringify(original)).toContain("sensitive");
  expect(JSON.stringify(fallback)).not.toContain("sensitive");
  const placeholder = { type: "text", text: expect.stringContaining("provider rejected image input"),
    cache_control: image.cache_control };
  expect(fallback).toEqual({ messages: [{ role: "user", content: [placeholder, { ...nested, content: [placeholder] }] }] });
  expect(await run(model, anthropic, [200])).toEqual([fallback]);
  for (const field of ["baseURL", "modelId", "providerId"]) {
    expect((await run({ ...model, [field]: "other" }, anthropic, [200]))[0]).toBe(anthropic);
  }
});
it.each([400, 422])("does not learn from a failed retry after %i", async (status) => {
  const key = { ...model, modelId: "bad" + status };
  await run(key, anthropic, [status, 400]);
  await run(key, anthropic, [status, 200], false);
  expect((await run(key, anthropic, [200]))[0]).toBe(anthropic);
});
it.each(["invalid_request_error maximum context length exceeded", "invalid_request_error prompt is too long",
  "context_exceeded", "authentication_error", "permission_error"])("does not retry %s", async (message) => {
  await run({ ...model, modelId: "non-retry" }, anthropic, [400], true, message);
});
it("does not change text bytes, tool arguments, schemas or non-media 400s", async () => {
  const body = { tools: [image], messages: [
    { role: "assistant", content: [{ type: "tool_use", input: image }] },
    { role: "user", content: [{ type: "text", text: JSON.stringify(image) }] },
  ] };
  expect((await run(model, body, [400]))[0]).toBe(body);
});
it("projects OpenAI Chat and Responses input slots on 422 and preserves output IDs", async () => {
  const key = { ...model, modelId: "openai" };
  const part = { type: "input_image", image_url: "sensitive" };
  const [, output] = await run(key, { input: [{ role: "user", content: [part] },
    { type: "function_call_output", call_id: "1", output: [part] }] }, [422, 200]);
  expect(JSON.stringify(output)).not.toContain("sensitive");
  expect(JSON.stringify(output).match(/input_text/g)).toHaveLength(2);
  expect(JSON.stringify(output)).toContain('"call_id":"1"');
  const [chat] = await run(key, { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "sensitive" } }] }] }, [200]);
  expect(JSON.stringify(chat)).not.toContain("sensitive");
  expect(JSON.stringify(chat)).toContain('"type":"text"');
});
