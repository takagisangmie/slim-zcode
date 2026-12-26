import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import { TuiApp } from "../src/app.js";
import { SessionEventType, type SessionEvent } from "@zcode/contracts";
import type { TuiOptions } from "../src/types.js";
import { SPINNER_FRAME_INTERVAL_MS } from "../src/app-motion.js";
import { getZCodeCopy } from "@zcode/i18n";
import { activeTurnActivity, formatActiveElapsed, InputActiveStatus } from "../src/app-input-status.js";
import type { Message, ToolTranscriptPart, ThoughtTranscriptPart } from "../src/app-model.js";
import { buildToolTranscriptProjection } from "../src/app-tool-transcript.js";
import { displayWidth, truncateDisplay } from "../src/app-terminal-width.js";
import { ThoughtTranscriptPartFrame } from "../src/app-thought-components.js";
import { MessageRow } from "../src/app-transcript-components.js";
import { applyModelStreamingEvent } from "../src/app-model-streaming.js";

const en = getZCodeCopy("en-US").tui;
const zh = getZCodeCopy("zh-CN").tui;
const contextUsage = { contextUsed: 446000, contextWindow: 500000 };
const widths = [60, 80, 100, 112, 150];
function tool(toolName: string, input: Record<string, string>): ToolTranscriptPart {
  return { type: "tool", toolName, toolCallId: toolName, status: "running",
    ...buildToolTranscriptProjection(toolName, input) };
}
function thought(status: ThoughtTranscriptPart["status"], text: string): ThoughtTranscriptPart {
  return { type: "thought", text, status, contentCharCount: text.length };
}
function text(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  return React.isValidElement<{ children?: React.ReactNode }>(node) ? text(node.props.children) : "";
}

test("latest active tool uses projected title or first detail and preserves concurrency", () => {
  const read = tool("Read", { file_path: "src/index.ts" });
  const bash = tool("Bash", { command: "pnpm   test\n--offline" });
  const message: Message = { role: "agent", content: "", parts: [read, bash] };
  assert.equal(activeTurnActivity([message], "working", en), "Bash: pnpm test --offline (+1)");
  bash.status = "completed";
  assert.equal(activeTurnActivity([message], "", en), "Read: src/index.ts");
  assert.equal(activeTurnActivity([message, { role: "user", content: "new" }], en.status.ready, en), "Thinking...");
  assert.equal(activeTurnActivity([message, { role: "agent", content: "" }], en.status.compacting, en), en.status.compacting);
  read.status = "failed";
  assert.equal(activeTurnActivity([message], "", zh), "思考中...");
  assert.equal(activeTurnActivity([message], " Calling \n model... ", en), "Calling model...");
});

test("uses localized stream activities without showing raw tool arguments", () => {
  let status = "";
  for (const [kind, label] of [["reasoning_delta", zh.status.thinking], ["text_delta", zh.status.writing],
    ["tool_input_delta", zh.status.preparingTool("Read")]]) {
    applyModelStreamingEvent({ kind, toolName: "Read", delta: "value" }, {
      assistantMessageIdsByToolCallId: new Map(), setMessages() {}, setLiveModelText() {},
      setStatus(value) { status = value; },
    }, zh);
    assert.equal(status, label);
  }
});

test("elapsed time uses whole seconds, fixed spinner overrides and no active subtree when idle", () => {
  for (const [ms, label] of [[0, "0s"], [9999, "9s"], [60000, "1m00s"], [65000, "1m05s"]] as const) {
    assert.equal(formatActiveElapsed(ms), label);
    assert.equal(text(InputActiveStatus({ active: true, activity: en.status.compacting, frameMs: 0,
      elapsedMs: ms, copy: en })), "⠋ Compressing context... " + label + " · esc to interrupt");
  }
  const idle = InputActiveStatus({ active: false, contextUsage, activity: "stale", elapsedMs: 9000 });
  assert.equal(idle.type, "box");
  assert.equal(text(idle), "446K (89%)");
});

for (const width of widths) {
  test("OpenTUI status keeps spinner, timer, hint and badge on one row at " + width, async () => {
    const copy = width === 80 || width === 150 ? zh : en;
    const activity = "Bash: " + "正在检查路径 documents/".repeat(20) + " (+1)";
    let view: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      await act(async () => {
        view = await testRender(React.createElement(InputActiveStatus, { active: true, activity, copy,
          frameMs: 0, elapsedMs: 65000, contextUsage, contentWidth: width }), { width, height: 3 });
        await view.renderOnce();
      });
      assert.ok(view);
      await view.renderOnce();
      const lines = view.captureCharFrame().split("\n").filter((line) => line.trim());
      assert.equal(lines.length, 1);
      const row = lines[0]!;
      assert.match(row, /⠋ Bash: 正在/);
      assert.ok(row.includes("... (+1) 1m05s · " + copy.input.activeStatusHint), row);
      assert.ok(row.endsWith("446K (89%)"), row);
      assert.equal(displayWidth(row), width);
    } finally {
      await act(async () => { view?.renderer.destroy(); });
    }
  });
}

test("collapsed thought follows live tail, returns to topic and omits empty separator", () => {
  for (const width of widths) {
    for (const status of ["thinking", "thought"] as const) {
      const prefix = status === "thinking" ? "+ 思考中...: " : "+ 已思考: ";
      const last = "正在检查 路径" + "测试".repeat(99);
      const part = thought(status, "\r\n  第一行   主题 \n\n" + last.replace(" ", "\t   ") + " \n \n");
      const frame = ThoughtTranscriptPartFrame({ copy: zh, part, terminalWidth: width, expanded: false, onToggle() {} });
      const expected = status === "thinking" ? last : "第一行 主题";
      assert.equal(text(frame), prefix + truncateDisplay(expected, width - displayWidth(prefix) - 4));
      assert.ok(displayWidth(text(frame)) <= width - 4);
      const empty = ThoughtTranscriptPartFrame({ copy: zh, part: thought(status, "\r\n  "), expanded: false, onToggle() {} });
      assert.equal(text(empty), prefix.slice(0, -2));
    }
  }
});

test("MessageRow passes its width to a one-line thought that expands and collapses on mouse up", async () => {
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  const part = thought("thought", "主题\n点击展开全文");
  try {
    await act(async () => {
      view = await testRender(React.createElement(MessageRow, {
        copy: zh, index: 0, message: { content: "", role: "agent", parts: [part] }, terminalWidth: 60,
      }), { height: 12, width: 60, useMouse: true });
      await view.renderOnce();
    });
    assert.ok(view);
    await view.renderOnce();
    const first = view.captureCharFrame().split("\n");
    const y = first.findIndex((row) => row.includes("+ 已思考: 主题"));
    assert.ok(y >= 0, first.join("\n"));
    assert.equal(first.filter((line) => line.trim()).length, 1);
    for (const expanded of [true, false]) {
      await act(async () => { await view!.mockMouse.click(3, y); });
      await view.renderOnce();
      const screen = view.captureCharFrame();
      assert.equal(screen.includes("点击展开全文"), expanded, screen);
      assert.ok(screen.includes(expanded ? "- 已思考" : "+ 已思考: 主题"), screen);
    }
  } finally {
    await act(async () => { view?.renderer.destroy(); });
  }
});

test("live main-session events drive the tool bar and stop its timer at completion", async (t) => {
  const start = t.mock.method(globalThis, "setInterval");
  const clear = t.mock.method(globalThis, "clearInterval");
  const spinners = () => start.mock.calls.filter((call) => call.arguments[1] === SPINNER_FRAME_INTERVAL_MS);
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  const turn = Promise.withResolvers<{ response: string }>();
  const options: TuiOptions = {
    noColor: true, stderr: process.stderr, stdin: process.stdin, stdout: process.stdout,
    submitPrompt: async (_prompt, { onEvent }) => {
      const payload = { toolName: "Read", toolCallId: "read-1", input: { file_path: "src/测试.ts" } };
      for (const type of [SessionEventType.ToolCallScheduled, SessionEventType.ToolCallStarted]) {
        await onEvent?.({ id: type, type, payload } as SessionEvent);
      }
      return turn.promise;
    },
  };
  try {
    await act(async () => {
      view = await testRender(React.createElement(TuiApp, {
        copySelection: async () => ({ kind: "empty" }), hasCopyableSelection: () => false,
        onExit: () => {}, options,
      }), { height: 24, width: 80, kittyKeyboard: true });
    });
    assert.ok(view);
    await view.renderOnce();
    assert.equal(spinners().length, 0);
    await act(async () => { await view!.mockInput.typeText("inspect"); });
    await act(async () => { view!.mockInput.pressEnter(); });
    await view.renderOnce();
    const active = view.captureCharFrame();
    assert.match(active, /Read: src[/\\]测试\.ts \d+s · esc to interrupt/);
    const timer = spinners().at(-1)?.result;
    assert.ok(timer);
    await act(async () => { turn.resolve({ response: "done" }); });
    await view.renderOnce();
    assert.doesNotMatch(view.captureCharFrame(), /esc to interrupt/);
    assert.ok(clear.mock.calls.some((call) => call.arguments[0] === timer));
  } finally {
    turn.resolve({ response: "done" });
    await act(async () => { view?.renderer.destroy(); });
  }
});
