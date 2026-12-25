import type { JsonObject, JsonValue } from "@zcode/model-option-map";
import { isContextExceededFailure } from "./failure-inspection.js";

const rejected = new Set<string>();
const images = new Set(["image", "image_url", "input_image"]);
const media = new Set([...images, "input_file", "file", "document", "input_audio", "video", "video_url"]);

function object(value: JsonValue): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Only visit protocol content slots. Tool arguments, schemas and JSON in text are opaque.
function projectParts(value: JsonValue, responses: boolean): JsonValue {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const parts = value.map((part: JsonValue) => {
    if (!object(part) || typeof part.type !== "string") return part;
    if (part.type === "tool_result") {
      const content = projectParts(part.content, responses);
      if (content === part.content) return part;
      changed = true;
      return { ...part, content };
    }
    if (!media.has(part.type)) return part;
    changed = true;
    const kind = images.has(part.type) ? "image" : "media";
    return {
      type: responses ? "input_text" : "text",
      text: "[Omitted " + kind + " because the provider rejected " + kind + " input. Continue using the available text.]",
      ...(part.cache_control ? { cache_control: part.cache_control } : {}),
    };
  });
  return changed ? parts : value;
}

function projectBody(body: JsonObject): JsonObject {
  const responses = Array.isArray(body.input);
  const key = responses ? "input" : "messages";
  const items = body[key];
  if (!Array.isArray(items)) return body;
  let changed = false;
  const projected = items.map((item: JsonValue) => {
    if (!object(item)) return item;
    const output = responses && item.type === "function_call_output";
    if (!output && item.role !== "user" && item.role !== "tool") return item;
    const slot = output ? "output" : "content";
    const parts = projectParts(item[slot], responses);
    if (parts === item[slot]) return item;
    changed = true;
    return { ...item, [slot]: parts };
  });
  return changed ? { ...body, [key]: projected } : body;
}

// One instance per logical request, including any transient transport retries.
// Never persist inferred capabilities or rewrite the canonical transcript.
export class ModelMediaRecovery {
  private readonly key: string;
  private attempted = false;
  private strippedResponseOk = false;

  constructor(model: { providerId: string; baseURL?: string; modelId: string }) {
    this.key = JSON.stringify([model.providerId, model.baseURL ?? "", model.modelId]);
  }

  async send(
    body: JsonObject,
    send: (body: JsonObject) => Promise<Response>,
    readError: (res: Response) => Promise<string | undefined>,
    signal?: AbortSignal | null,
  ): Promise<Response> {
    this.strippedResponseOk = false;
    const projected = projectBody(body);
    if (projected === body) return send(body);
    if (!this.attempted && !rejected.has(this.key)) {
      const response = await send(body);
      if (response.status !== 400 && response.status !== 422) return response;
      const message = await readError(response).catch(() => undefined);
      if (!message || signal?.aborted || isContextExceededFailure({ message }) ||
          !/invalid[ _-]request|validation[ _-]error|unsupported[ _-](image|media)|does not support (image|media)/i.test(message)) {
        return response;
      }
      this.attempted = true;
      await response.body?.cancel().catch(() => {});
      signal?.throwIfAborted();
    }
    const response = await send(projected);
    this.strippedResponseOk = response.ok;
    return response;
  }

  // A 200 can still contain an SSE error. Only a completed model call is evidence.
  commit(): void {
    if (this.attempted && this.strippedResponseOk) rejected.add(this.key);
  }
}
