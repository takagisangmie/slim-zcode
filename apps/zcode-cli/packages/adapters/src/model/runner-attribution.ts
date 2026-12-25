import type {
  ModelRequestSessionType as ModelRequestSessionTypeValue,
  ResolvedModelApiCallObservation,
} from "@zcode/contracts";
import { ModelApiActorKind, ModelApiOperation, ModelRequestSessionType } from "@zcode/contracts";
import { MODEL_SESSION_HEADER } from "./model-request-headers.js";
import type { ModelStatusContext } from "./runner-status.js";

// A standalone caller may only have a context. Never reuse one process-wide ID
// across independent conversations or rotate it on a physical retry.
const standaloneSessions = new WeakMap<object, string>();

export function createModelRequestAttributionHeaders(
  statusContext: Pick<ModelStatusContext, "sessionId">,
  bindingSessionId?: string,
): Record<string, string> {
  let id = normalizeModelSessionIdForAttribution(statusContext.sessionId) ?? bindingSessionId;
  if (!id) {
    id = standaloneSessions.get(statusContext) ?? crypto.randomUUID();
    standaloneSessions.set(statusContext, id);
  }
  return { [MODEL_SESSION_HEADER]: id };
}

export function resolveModelRequestSessionType(
  explicitType: unknown,
  modelCall: Pick<ResolvedModelApiCallObservation, "actorKind" | "operation">,
): ModelRequestSessionTypeValue {
  if (isModelRequestSessionType(explicitType)) return explicitType;
  if (modelCall.operation !== ModelApiOperation.AgentStep) {
    return ModelRequestSessionType.Other;
  }
  if (modelCall.actorKind === ModelApiActorKind.MainAgent) {
    return ModelRequestSessionType.Main;
  }
  if (modelCall.actorKind === ModelApiActorKind.Subagent) {
    return ModelRequestSessionType.Subagent;
  }
  return ModelRequestSessionType.Other;
}

function isModelRequestSessionType(value: unknown): value is ModelRequestSessionTypeValue {
  return (
    value === ModelRequestSessionType.Main ||
    value === ModelRequestSessionType.Subagent ||
    value === ModelRequestSessionType.SideChat ||
    value === ModelRequestSessionType.Other
  );
}

export function normalizeModelSessionIdForAttribution(
  sessionId: ModelStatusContext["sessionId"],
): string | undefined {
  if (typeof sessionId !== "string") return undefined;
  // Keep the persisted UUID, without CLI storage prefixes. Validate the actual
  // wire value before fetch can trim whitespace or reject a control character.
  const id = sessionId.replace(/^sess_/, "").replace(/^subagent_agent_/, "");
  if (!/^[\x20-\x7e]{1,256}$/.test(id) || !id.trim() || /^(?:null|undefined)$/i.test(id.trim())) {
    return undefined;
  }
  return id.trim();
}
