import React from "react";
import type { TuiCopy } from "@zcode/i18n";
import type { ThoughtTranscriptPart } from "./app-model.js";
import { displayWidth, truncateDisplay } from "./app-terminal-width.js";
import { palette } from "./app-model.js";
import { DEFAULT_TUI_COPY } from "./app-locale.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const COLLAPSED_MARKER = "+";
const EXPANDED_MARKER = "-";

export function ThoughtTranscriptPartView({
  copy = DEFAULT_TUI_COPY,
  part,
  terminalWidth = 100,
}: {
  copy?: TuiCopy;
  part: ThoughtTranscriptPart;
  terminalWidth?: number;
}): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false);
  return h(ThoughtTranscriptPartFrame, {
    copy,
    expanded,
    onToggle: () => setExpanded((current) => !current),
    part,
    terminalWidth,
  });
}

export function ThoughtTranscriptPartFrame({
  copy = DEFAULT_TUI_COPY,
  expanded,
  onToggle,
  part,
  terminalWidth = 100,
}: {
  copy?: TuiCopy;
  expanded: boolean;
  onToggle: () => void;
  part: ThoughtTranscriptPart;
  terminalWidth?: number;
}): React.ReactElement {
  const label = thoughtPlaceholderLabel(part, copy);
  const marker = expanded ? EXPANDED_MARKER : COLLAPSED_MARKER;
  const header = marker + " " + label;
  const prefix = header + ": ";
  const text = expanded ? "" : part.text.trim();
  // Read only the relevant edge of a long thought on each streaming update.
  const line = part.status === "thinking"
    ? text.slice(Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1)
    : text.split(/[\r\n]/u, 1)[0] ?? "";
  const snippet = line.replace(/[\s\x00-\x1f\x7f]+/gu, " ").trim();
  const limit = Math.max(12, terminalWidth - displayWidth(prefix) - 4);

  return h(
    "box",
    {
      onMouseUp: onToggle,
      style: {
        backgroundColor: "transparent",
        flexDirection: "column",
        marginBottom: 1,
        marginTop: 1,
        width: "100%",
      },
    },
    h(
      "text",
      {
        selectable: false,
        style: { fg: part.status === "thinking" ? palette.accent : palette.muted, height: 1, wrapMode: "none" },
      },
      snippet ? prefix + truncateDisplay(snippet, limit) : header,
    ),
    ...(expanded
      ? [
          h(
            "text",
            {
              key: "thought-content",
              style: { fg: palette.muted, width: "100%", wrapMode: "word" },
            },
            part.text.trim() + (part.status === "thought" && part.contentCharCount > part.text.length
              ? "\n" + copy.transcript.thoughtTruncated : ""),
          ),
        ]
      : []),
  );
}

export function thoughtPlaceholderLabel(part: ThoughtTranscriptPart, copy: TuiCopy): string {
  return part.status === "thinking"
    ? copy.transcript.thought.thinking
    : copy.transcript.thought.complete;
}
