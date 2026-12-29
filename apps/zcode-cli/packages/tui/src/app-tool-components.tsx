import React from "react";
import type { TuiCopy } from "@zcode/i18n";
import { DEFAULT_TUI_COPY } from "./app-locale.js";
import type { ToolResultDisplayLine, ToolTranscriptPart } from "./app-model.js";
import { ShikiDiffView, diffViewForWidth } from "./app-shiki-diff-view.js";
import { palette } from "./app-model.js";
import { truncateDisplay } from "./app-terminal-width.js";
import { activeTuiTheme } from "./theme/index.js";

const MAX_OUTPUT_LINES = 8;
const OUTPUT_LINE_INDENT_WIDTH = 4;
const TOOL_DETAIL_INDENT = "  ";
const TOOL_OUTPUT_LINE_INDENT = "    ";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

interface ToolViewProps {
  part: ToolTranscriptPart;
  terminalWidth?: number;
  defaultCollapsed?: boolean;
  copy?: TuiCopy;
}

export function ToolTranscriptPartView(props: ToolViewProps) {
  // Unpinned tools follow their age. Only an explicit click overrides that default.
  const [pinned, setPinned] = React.useState<boolean>();
  const expanded = pinned ?? (!props.defaultCollapsed || props.part.status !== "completed");
  return ToolTranscriptPartFrame({ ...props, expanded, onToggle: () => setPinned(!expanded) });
}

function toolSummary(part: ToolTranscriptPart, copy: TuiCopy) {
  const label = part.title?.startsWith(part.toolName + " ")
    ? part.title.slice(part.toolName.length + 1)
    : part.title || part.detailLines[0]?.replace(/^(command|file_path):\s*/u, "");
  let summary = part.toolName + (label ? ": " + label.replace(/\s+/gu, " ").trim() : "");
  const lines = part.outputLineCount ?? (part.output ? part.output.split("\n").length : 0);
  if (part.resultDisplay?.structuredPatch?.length) {
    let plus = 0,
      minus = 0;
    for (const hunk of part.resultDisplay.structuredPatch)
      for (const line of hunk.lines) {
        if (line.startsWith("+")) plus++;
        if (line.startsWith("-")) minus++;
      }
    summary += " (+" + plus + "/-" + minus + ")";
  } else if (lines > 1) summary += " (" + copy.transcript.outputLines(lines) + ")";
  return summary;
}

export function ToolTranscriptPartFrame({
  expanded = true,
  onToggle,
  copy = DEFAULT_TUI_COPY,
  part,
  terminalWidth = 100,
}: ToolViewProps & { expanded?: boolean; onToggle?: () => void }): React.ReactElement {
  const statusColor = colorForStatus(part.status);
  const title = part.title ?? `Tool ${part.toolName} ${part.status}`;
  const header = h(
    "box",
    { key: "header", onMouseUp: onToggle, style: { height: 1, flexShrink: 0, width: "100%" } },
    h(
      "text",
      {
        selectable: false,
        style: { fg: part.title ? palette.muted : statusColor, wrapMode: "none", height: 1 },
      },
      truncateDisplay(
        expanded ? "- " + title.replace(/\s+/gu, " ") : "+ " + toolSummary(part, copy),
        Math.max(1, terminalWidth - 6),
      ),
    ),
  );
  if (!expanded) return header;
  const outputLines = part.output
    ? restoredOutputLines(part.output, terminalWidth, part.outputLineCount, part.outputClipped)
    : [];
  // tool rows should align with assistant text; child detail rows carry their own indent.
  return h(
    "box",
    {
      key: "expanded",
      style: {
        backgroundColor: "transparent",
        flexDirection: "column",
        marginTop: 1,
        width: "100%",
      },
    },
    header,
    ...part.detailLines.map((line, index) =>
      h(
        "text",
        { key: `detail-${index}`, style: { fg: palette.muted } },
        `${TOOL_DETAIL_INDENT}${line}`,
      ),
    ),
    ...(part.resultDisplay
      ? [
          ...(part.resultDisplay.title
            ? [
                h(
                  "text",
                  { key: "result-title", style: { fg: palette.muted } },
                  `${TOOL_DETAIL_INDENT}${part.resultDisplay.title}`,
                ),
              ]
            : []),
          ...resultDisplayNodes(part.resultDisplay, terminalWidth),
        ]
      : []),
    ...(outputLines.length > 0
      ? [
          h(
            "text",
            { key: "output-title", style: { fg: palette.muted } },
            `${TOOL_DETAIL_INDENT}output:`,
          ),
          ...outputLines.map((line, index) =>
            h(
              "text",
              { key: `output-${index}`, style: { fg: palette.muted } },
              `${TOOL_OUTPUT_LINE_INDENT}${line}`,
            ),
          ),
        ]
      : []),
    ...(part.error ? [h("text", { key: "error", style: { fg: palette.danger } }, part.error)] : []),
  );
}

function resultDisplayNodes(
  display: NonNullable<ToolTranscriptPart["resultDisplay"]>,
  terminalWidth: number,
): React.ReactElement[] {
  if (display.structuredPatch?.length) {
    return [
      h(ShikiDiffView, {
        filePath: display.filePath,
        key: "result-shiki-diff",
        structuredPatch: display.structuredPatch,
        terminalWidth,
        truncated: display.truncated,
        view: diffViewForWidth(terminalWidth),
      }),
    ];
  }
  return display.lines.map((line, index) =>
    h(
      "text",
      { key: `result-${index}`, style: styleForDiffLine(line) },
      `${TOOL_DETAIL_INDENT}${line.text}`,
    ),
  );
}

function colorForStatus(status: ToolTranscriptPart["status"]): string {
  if (status === "completed") return palette.success;
  if (status === "failed") return palette.danger;
  if (status === "running") return palette.accent;
  return palette.warning;
}

function styleForDiffLine(line: ToolResultDisplayLine): Record<string, string> {
  const theme = activeTuiTheme();
  if (line.tone === "addition") {
    return { bg: theme.diffAddedBg, fg: theme.diffAdded };
  }
  if (line.tone === "deletion") {
    return { bg: theme.diffRemovedBg, fg: theme.diffRemoved };
  }
  return { fg: line.tone === "meta" ? theme.diffLineNumber : theme.diffContext };
}

function restoredOutputLines(
  output: string,
  terminalWidth: number,
  total?: number,
  clipped?: boolean,
): string[] {
  const width = Math.max(20, terminalWidth - OUTPUT_LINE_INDENT_WIDTH);
  const lines = output.split(/\r?\n/u);
  const visible = lines.slice(0, MAX_OUTPUT_LINES).map((line) => truncateDisplay(line, width));
  const hidden = (total ?? lines.length) - visible.length;
  if (clipped && lines.length <= MAX_OUTPUT_LINES) visible.push("[truncated]");
  if (hidden > 0) {
    visible.push(`[truncated ${hidden} lines]`);
  }
  return visible.filter((line) => line.trim().length > 0);
}
