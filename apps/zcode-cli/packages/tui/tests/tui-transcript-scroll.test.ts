import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import type { MouseEvent, ScrollBoxRenderable } from "@mbears/opentui-core";
import {
  bindTranscriptScroll,
  handleTranscriptNavigation,
  transcriptScroll,
} from "../src/app-transcript-scroll.js";

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let top = 1000;
  const writes: number[] = [];
  const box = Object.assign(new EventEmitter(), {
    viewport: { height: 28 },
    scrollHeight: 2028,
    isDestroyed: false,
  }) as unknown as ScrollBoxRenderable;
  Object.defineProperty(box, "scrollTop", {
    get: () => top,
    set(value: number) {
      top = value;
      writes.push(value);
    },
  });
  const controller = transcriptScroll(box, Date.now);
  const tick = (ms: number) => t.mock.timers.tick(ms);
  const wheel = (direction = "up", shift = false) => {
    let stopped = false;
    controller.wheel({
      scroll: { direction, delta: 1 },
      modifiers: { shift, ctrl: false, alt: false },
      stopPropagation: () => {
        stopped = true;
      },
    } as MouseEvent);
    return stopped;
  };
  return { box, controller, wheel, tick, writes };
}

test("single wheel steps three lines and slow notches stay precise", (t) => {
  const { wheel, tick, writes } = fixture(t);
  assert.equal(wheel(), true);
  tick(150);
  wheel();
  tick(150);
  wheel("down");
  tick(150);
  assert.deepEqual(writes, [997, 994, 997]);
});

test("a batched input chunk causes one write and acceleration caps at six", (t) => {
  const { wheel, tick, writes } = fixture(t);
  for (let i = 0; i < 64; i++) wheel();
  assert.deepEqual(writes, []);
  tick(3);
  assert.deepEqual(writes, []);
  tick(1);
  assert.deepEqual(writes, [1000 - (3 + 4 + 5 + 61 * 6)]);
  wheel("down");
  tick(30);
  assert.equal(writes[1], writes[0]! + 3);
});

test("continued input does not defer a frame and respects the wheel rate limit", (t) => {
  const { wheel, tick, writes } = fixture(t);
  for (let i = 0; i < 96; i++) {
    wheel();
    tick(10);
    if (i === 3) assert.ok(writes.length > 0);
  }
  tick(40);
  assert.ok(writes.length <= 61);
  assert.equal(writes.at(-1), 1000 - (96 * 6 - 6));
});

test("regular 30 ms wheel ticks reuse most of the transcript viewport", (t) => {
  const { wheel, tick, writes } = fixture(t);
  for (let i = 0; i < 6; i++) {
    wheel();
    tick(30);
  }
  assert.deepEqual(writes, [997, 993, 988, 983, 978, 973]);
});

test("direction reversal at a boundary works and shift and horizontal scroll pass through", (t) => {
  const { box, wheel, tick, writes } = fixture(t);
  assert.equal(wheel("right"), false);
  assert.equal(wheel("up", true), false);
  assert.deepEqual(writes, []);
  box.scrollTop = 0;
  for (let i = 0; i < 50; i++) wheel();
  wheel("down");
  tick(40);
  assert.deepEqual(writes, [0, 3]);
});

test("keyboard navigation cancels a pending wheel and preserves draft editing keys", (t) => {
  const { box, controller, wheel, tick } = fixture(t);
  wheel();
  controller.navigate("pageup");
  tick(50);
  assert.equal(box.scrollTop, 973);
  bindTranscriptScroll(box);
  const root = { findDescendantById: () => box };
  const press = (name: string, draft = "", ctrl = false) =>
    handleTranscriptNavigation(root, { name, ctrl, shift: false, meta: false }, draft);
  assert.equal(press("home", "draft"), false);
  assert.equal(press("pageup", "", true), false);
  assert.equal(press("left"), false);
  assert.equal(press("pagedown"), true);
  assert.equal(box.scrollTop, 1000);
  assert.equal(press("end"), true);
  assert.equal(box.scrollTop, 2000);
  assert.equal(press("home"), true);
  assert.equal(box.scrollTop, 0);
});

test("unmount cancels input and does not retain a timer on rebind", (t) => {
  const { box, tick, writes } = fixture(t);
  bindTranscriptScroll(box);
  bindTranscriptScroll(box);
  assert.equal(box.listenerCount("destroyed"), 1);
  box.viewport.onMouseScroll?.({
    scroll: { direction: "up", delta: 1 },
    modifiers: { shift: false },
    stopPropagation() {},
  } as MouseEvent);
  box.emit("destroyed");
  tick(100);
  assert.deepEqual(writes, []);
});
