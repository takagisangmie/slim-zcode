import React from "react";
import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import type { Message } from "./app-model.js";
import { bindTranscriptScroll } from "./app-transcript-scroll.js";

function setting(value: string | undefined, minimum: number) {
  const n = Number(value);
  return value?.trim() && Number.isSafeInteger(n) && n >= minimum ? n : 20;
}

export function transcriptSettings(env = process.env) {
  const visible = setting(env.ZCODE_TUI_VISIBLE_MESSAGES, 0);
  return {
    visible,
    batch: setting(env.ZCODE_TUI_LOAD_BATCH, 1),
    ceiling: Math.max(visible * 3, 60),
  };
}

export function transcriptWindow(length: number, count: number, batch: number) {
  const hidden = count ? Math.max(0, length - count) : 0;
  return { hidden, next: Math.min(hidden, batch) };
}

export function historical(message: Message, index: number, total: number) {
  return (
    index < total - 2 &&
    !message.streaming &&
    !message.parts?.some((part) => part.type === "tool" && part.status !== "completed")
  );
}

export function useTranscriptWindow(messages: Message[]) {
  const [{ visible, batch, ceiling }] = React.useState(() => transcriptSettings());
  const [count, setCount] = React.useState(visible);
  const box = React.useRef<ScrollBoxRenderable | null>(null);
  const previous = React.useRef({ first: messages[0], length: messages.length });
  const { hidden, next } = transcriptWindow(messages.length, count, batch);
  const load = React.useCallback(() => {
    if (box.current) bindTranscriptScroll(box.current)?.loadEarlier();
  }, []);
  React.useLayoutEffect(() => {
    const view = box.current;
    if (!view) return;
    const controller = bindTranscriptScroll(view)!;
    const replaced =
      previous.current.first !== messages[0] &&
      (!messages[0]?.id || previous.current.first?.id !== messages[0]?.id);
    // React may batch the prompt and first assistant event in one render.
    const submitted =
      count > ceiling &&
      messages.length > previous.current.length &&
      messages.slice(previous.current.length).some((message) => message.role === "user");
    previous.current = { first: messages[0], length: messages.length };
    controller.connect({
      earlier: next ? () => setCount(count + next) : undefined,
      bottom: count > ceiling ? () => setCount(visible) : undefined,
    });
    if (replaced || submitted) {
      controller.navigate("end");
      setCount(visible);
    }
  }, [messages, count, next, visible, ceiling]);
  return { box, hidden, next, load };
}
