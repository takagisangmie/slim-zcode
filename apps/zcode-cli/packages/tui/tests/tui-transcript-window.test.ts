import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import type { MouseEvent, ScrollBoxRenderable } from "@mbears/opentui-core";
import { getZCodeCopy } from "@zcode/i18n";
import { toolPreview, thoughtPreview } from "@zcode/shared";
import { ContentPane, transcriptFrame } from "../src/app-transcript-components.js";
import { historical, transcriptSettings, transcriptWindow } from "../src/app-transcript-window.js";
import { transcriptScroll, bindTranscriptScroll } from "../src/app-transcript-scroll.js";
import { ToolTranscriptPartView, ToolTranscriptPartFrame } from "../src/app-tool-components.js";
import { ThoughtTranscriptPartFrame } from "../src/app-thought-components.js";
import { appendAgentResult } from "../src/app-submit.js";
import {
  appendStreamingThoughtDelta,
  markStreamingThoughtComplete,
  finalizeStreamProjectedMessages,
} from "../src/app-transcript-stream.js";
import type { Message, ToolTranscriptPart } from "../src/app-model.js";
import { previewTranscript } from "../../cli/src/tui-transcript-preview.js";

const messages: Message[] = Array.from({ length: 250 }, (_, i) => ({
  role: "user",
  content: "row-" + i,
  id: i % 2 ? "id-" + i : undefined,
}));
const tool: ToolTranscriptPart = {
  type: "tool",
  toolName: "Bash",
  toolCallId: "x",
  status: "completed",
  detailLines: ["command: ls -la"],
  output: "one\ntwo",
  outputLineCount: 42,
};
const zh = getZCodeCopy("zh-CN").tui;
const h = React.createElement;
type View = Awaited<ReturnType<typeof testRender>>;
function text(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  return React.isValidElement<{ children?: React.ReactNode }>(node)
    ? text(node.props.children)
    : "";
}
async function mount(component: React.ReactElement, check: (view: View) => Promise<void>) {
  let view: View | undefined;
  try {
    await act(async () => {
      view = await testRender(component, { height: 24, width: 112, useMouse: true });
    });
    assert.ok(view);
    await view.renderOnce();
    await view.renderOnce();
    await check(view);
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
}

test("default tail, last partial batch, opt-out and invalid settings", () => {
  assert.deepEqual(transcriptSettings({}), { visible: 20, batch: 20, ceiling: 60 });
  assert.deepEqual(
    transcriptSettings({ ZCODE_TUI_VISIBLE_MESSAGES: "35", ZCODE_TUI_LOAD_BATCH: "7" }),
    { visible: 35, batch: 7, ceiling: 105 },
  );
  assert.deepEqual(
    transcriptSettings({ ZCODE_TUI_VISIBLE_MESSAGES: "-1", ZCODE_TUI_LOAD_BATCH: "0" }),
    { visible: 20, batch: 20, ceiling: 60 },
  );
  assert.deepEqual(transcriptWindow(250, 0, 20), { hidden: 0, next: 0 });
  assert.deepEqual(transcriptWindow(250, 240, 20), { hidden: 10, next: 10 });
  assert.equal(transcriptSettings({ ZCODE_TUI_VISIBLE_MESSAGES: "0" }).visible, 0);
});

test("250 rows mount the latest 20 and localized banner with stable global keys", () => {
  let clicks = 0;
  function children(count: number) {
    const frame = transcriptFrame(
      { messages, focused: false, copy: zh, terminalWidth: 112 },
      {
        box: { current: null },
        ...transcriptWindow(250, count, 20),
        load() {
          clicks++;
        },
      },
    );
    return (frame.props as { children: React.ReactElement[] }).children;
  }
  const first = children(20),
    next = children(40);
  assert.equal(first.length, 21);
  assert.match(text(first[0]), /已折叠 230 条更早消息.*加载更早 20 条/);
  (first[0]!.props as { onMouseUp: () => void }).onMouseUp();
  assert.equal(clicks, 1);
  assert.equal(first[1]!.key, "msg-230-user");
  assert.equal(first[2]!.key, "id-231");
  assert.deepEqual(
    first.slice(1).map((n) => n.key),
    next.slice(21).map((n) => n.key),
  );
});

test("wheel and PageUp load at top once per batch, preserve the anchor, and notify bottom", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const box = {
    scrollHeight: 110,
    scrollTop: 2,
    viewport: { height: 20 },
    stickyScroll: true,
    isDestroyed: false,
  };
  const control = transcriptScroll(box, Date.now);
  let loads = 0,
    bottom = 0;
  control.connect({
    earlier() {
      loads++;
    },
    bottom() {
      bottom++;
    },
  });
  const wheel = (direction: string) =>
    control.wheel({
      scroll: { direction, delta: 1 },
      modifiers: { shift: false },
      stopPropagation() {},
    } as MouseEvent);
  wheel("up");
  t.mock.timers.tick(4);
  assert.equal(loads, 1);
  for (let i = 0; i < 20; i++) wheel("up");
  box.scrollHeight += 84;
  control.resized();
  assert.equal(box.scrollTop, 84);
  assert.equal(box.stickyScroll, true);
  control.navigate("home");
  assert.equal(loads, 1);
  t.mock.timers.tick(121);
  control.navigate("pageup");
  assert.equal(loads, 2);
  box.scrollHeight += 70;
  control.resized();
  assert.equal(box.scrollTop, 70);
  control.navigate("end");
  assert.equal(bottom, 1);
  box.scrollTop--;
  wheel("down");
  t.mock.timers.tick(5);
  assert.equal(bottom, 2);
});

test("OpenTUI banner click, Home, PageUp, End and new prompts window live rows", async () => {
  let submit: () => void;
  function Demo() {
    const [rows, setRows] = React.useState(messages);
    submit = () => setRows([...rows, { role: "user", content: "new prompt" }]);
    return h(ContentPane, {
      id: "main-transcript",
      focused: false,
      messages: rows,
      terminalWidth: 112,
    });
  }
  await mount(h(Demo), async (view) => {
    const box = view.renderer.root.findDescendantById("main-transcript") as ScrollBoxRenderable;
    const control = bindTranscriptScroll(box)!;
    const count = () => box.content.getChildren().length;
    const paint = async () => {
      await view.renderOnce();
      await view.renderOnce();
    };
    const expand = async (trigger: () => void | Promise<void>, size: number) => {
      const height = box.scrollHeight;
      await act(async () => {
        await trigger();
      });
      await paint();
      assert.equal(count(), size + 1);
      assert.equal(box.scrollTop, box.scrollHeight - height);
      await new Promise((resolve) => setTimeout(resolve, 125));
    };
    assert.equal(count(), 21);
    box.scrollTop = 0;
    await paint();
    const y = view
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("230 earlier"));
    assert.ok(y >= 0, view.captureCharFrame());
    await expand(() => view.mockMouse.click(4, y), 40);
    await expand(() => control.navigate("home"), 60);
    box.scrollTop = 2;
    await expand(() => control.navigate("pageup"), 80);
    await act(async () => control.navigate("end"));
    await paint();
    assert.equal(count(), 21);
    assert.equal(box.scrollTop, box.scrollHeight - box.viewport.height);
    for (const size of [40, 60, 80]) await expand(() => control.navigate("home"), size);
    await act(async () => submit());
    await paint();
    assert.equal(count(), 21);
    assert.ok(view.captureCharFrame().includes("new prompt"));
  });
});

test("only older completed messages fold and collapsed diffs mount no children", () => {
  const message: Message = { role: "agent", content: "", parts: [tool] };
  assert.equal(historical(message, 247, 250), true);
  assert.equal(historical(message, 248, 250), false);
  assert.equal(historical({ ...message, streaming: true }, 0, 250), false);
  for (const status of ["running", "pending", "failed"] as const)
    assert.equal(historical({ ...message, parts: [tool, { ...tool, status }] }, 1, 250), false);
  const header = ToolTranscriptPartFrame({
    expanded: false,
    part: {
      ...tool,
      title: "Edit engine.ts",
      toolName: "Edit",
      resultDisplay: {
        lines: [],
        structuredPatch: [
          { oldStart: 1, newStart: 1, oldLines: 1, newLines: 1, lines: ["-a", "+b"] },
        ],
      },
    },
  });
  assert.equal(text(header), "+ Edit: engine.ts (+1/-1)");
  const only = React.Children.only((header.props as { children: React.ReactElement }).children);
  assert.equal(only.type, "text");
  assert.match(text(ToolTranscriptPartFrame({ part: tool })), /truncated 40 lines/);
});

test("OpenTUI tool folds as it ages, and user toggles override age", async () => {
  let change: (value: boolean) => void;
  function Demo() {
    const [old, setOld] = React.useState(false);
    change = setOld;
    return h(ToolTranscriptPartView, { part: tool, defaultCollapsed: old });
  }
  await mount(h(Demo), async (view) => {
    const screen = async () => {
      await view.renderOnce();
      return view.captureCharFrame();
    };
    assert.match(await screen(), /- Tool Bash completed/);
    await act(async () => change(true));
    assert.match(await screen(), /\+ Bash: ls -la \(42 lines\)/);
    assert.doesNotMatch(await screen(), /output:/);
    const click = async () => {
      const y = (await screen()).split("\n").findIndex((row) => row.includes("Bash"));
      await act(async () => {
        await view.mockMouse.click(3, y);
      });
    };
    await click();
    assert.match(await screen(), /output:/);
    await act(async () => change(false));
    await act(async () => change(true));
    assert.match(await screen(), /output:/);
    await click();
    assert.doesNotMatch(await screen(), /output:/);
  });
});

test("preview caps detach UTF-8 strings, preserve totals and leave source history intact", () => {
  const raw = "中文🙂".repeat(210000);
  const clipped = toolPreview(raw);
  assert.ok(Buffer.byteLength(clipped.output) <= 8192 && !clipped.output.includes("�"));
  assert.equal(clipped.outputClipped, true);
  const output = Array.from({ length: 2000 }, (_, i) => "line" + i).join("\r\n");
  const source = [
    {
      role: "agent" as const,
      content: "",
      parts: [
        { ...tool, input: {}, output, outputLineCount: undefined },
        { type: "thought" as const, text: raw },
      ],
    },
  ];
  const restoredMessages = previewTranscript(source);
  const [part, thought] = appendAgentResult([], { restoredMessages, response: "" })[0]!.parts!;
  assert.ok(part?.type === "tool" && thought?.type === "thought");
  assert.equal(part.outputLineCount, 2000);
  assert.equal(part.output?.split("\n").length, 24);
  assert.match(text(ToolTranscriptPartFrame({ part })), /truncated 1992 lines/);
  assert.equal(thought.contentCharCount, raw.length);
  assert.ok(Buffer.byteLength(thought.text) <= 16384 && !thought.text.includes("�"));
  assert.match(
    text(ThoughtTranscriptPartFrame({ copy: zh, expanded: true, onToggle() {}, part: thought })),
    /已截断显示/,
  );
  assert.equal((source[0]!.parts[1] as { text: string }).text, raw);
  const live = appendStreamingThoughtDelta([], "id", raw);
  for (const rows of [
    markStreamingThoughtComplete(live, "id"),
    finalizeStreamProjectedMessages(live),
  ]) {
    const done = rows[0]!.parts![0];
    assert.ok(done?.type === "thought");
    assert.deepEqual(
      { text: done.text, contentCharCount: done.contentCharCount },
      thoughtPreview(raw),
    );
  }
});
