import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEvent } from "@zcode/contracts";
import { createStreamBatch } from "../src/app-stream-batch.js";

function delta(text: string, kind = "text_delta", id = "msg1", turnId = "turn1") {
  return {
    type: "model_streaming",
    turnId,
    sessionId: "sess_1",
    payload: { kind, assistantMessageId: id, delta: text },
  } as SessionEvent;
}

test("a burst of UI deltas is delivered once per deadline without mutating input", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen: SessionEvent[] = [];
  const batch = createStreamBatch((e) => seen.push(e));
  const head = delta("你好");
  batch.push(head);
  t.mock.timers.tick(20);
  for (let i = 0; i < 240; i++) batch.push(delta("a"));
  assert.equal(seen.length, 0);
  t.mock.timers.tick(13);
  assert.deepEqual(seen, [delta("你好" + "a".repeat(240))]);
  assert.deepEqual(head, delta("你好"));
  batch.push(delta("b"));
  batch.flush();
  t.mock.timers.tick(50);
  assert.equal(seen.length, 2);
});

test("reasoning, tool, retry, finish, message, turn and session boundaries preserve order", () => {
  const seen: SessionEvent[] = [];
  const batch = createStreamBatch((e) => seen.push(e));
  const input = [
    delta("a"),
    delta("b", "reasoning_delta"),
    delta("c", "tool_call"),
    delta("d"),
    delta("e", "text_delta", "msg2"),
    delta("f", "text_delta", "msg2", "turn2"),
    { ...delta("g", "text_delta", "msg2", "turn2"), sessionId: "sess_2" } as SessionEvent,
    { ...delta(""), type: "stream_recovery_started" } as SessionEvent,
    delta("h"),
    delta("", "finish"),
  ];
  input.forEach(batch.push);
  assert.deepEqual(seen, input);
});

test("unmount drops pending output without a late render", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batch = createStreamBatch(() => assert.fail("delivered after disposal"));
  batch.push(delta("cancel"));
  batch.cancel();
  t.mock.timers.tick(100);
});
