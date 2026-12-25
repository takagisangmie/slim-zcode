import { SessionEventType, type SessionEvent } from "@zcode/contracts";

// Only batch the display projection, after event deduplication. Storage, tool
// execution, SSE recovery and the subagent directory still see every event.
export function createStreamBatch(deliver: (event: SessionEvent) => void) {
  let pending: SessionEvent | undefined;
  let payload: Record<string, unknown> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
    payload = undefined;
  }

  function flush() {
    const event = pending;
    cancel();
    if (event) deliver(event);
  }

  function push(event: SessionEvent) {
    const next = event.payload as Record<string, unknown> | null;
    if (event.type !== SessionEventType.ModelStreaming ||
        (next?.kind !== "text_delta" && next?.kind !== "reasoning_delta") ||
        typeof next.delta !== "string") {
      flush();
      deliver(event);
      return;
    }
    if (pending && payload && pending.sessionId === event.sessionId &&
        pending.turnId === event.turnId && payload.kind === next.kind &&
        payload.assistantMessageId === next.assistantMessageId) {
      payload.delta = String(payload.delta) + next.delta;
      return;
    }
    flush();
    payload = { ...next };
    pending = { ...event, payload };
    // Fixed deadline, not a debounce. Continuous output must keep advancing.
    timer = setTimeout(flush, 33);
  }

  return { push, flush, cancel };
}
