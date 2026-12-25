import { MarkdownRenderable } from "@mbears/opentui-core";
import { baseComponents, extend } from "@mbears/opentui-react";
import React from "react";
import { createMarkdownSyntaxStyle } from "./app-markdown-theme.js";
import { activeTuiTheme } from "./theme/index.js";

type MarkdownRenderMode = "markdown" | "code" | "plain";

// The transcript only culls whole messages. A report can have dozens of
// code/table children, each with its own hit grid and table framebuffer.
// Keep OpenTUI's original tree and layout for selection, highlighting and
// wrapping. Only prune the paint list after the initial/streaming layout.
class ReportMarkdown extends MarkdownRenderable {
  private painted = false;

  protected override _hasVisibleChildFilter(): boolean {
    const ready = this.painted;
    this.painted = !this.streaming;
    return ready && this.painted && this.getChildrenCount() > 3;
  }

  protected override _getVisibleChildren(): number[] {
    const visible: number[] = [];
    for (const child of this._childrenInZIndexOrder) {
      if (child.isDestroyed) continue;
      const y = child.screenY;
      if (!child.height || (y < this._ctx.height && y + child.height > 0)) {
        visible.push(child.num);
      }
    }
    return visible;
  }
}

if (process.platform === "win32") extend({ reportMarkdown: ReportMarkdown });

type MarkdownTextProps = {
  backgroundColor?: string;
  content: string;
  foregroundColor?: string;
  mode?: MarkdownRenderMode;
  streaming?: boolean;
};

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

export function detectMarkdownRenderMode(
  components: Record<string, unknown> = baseComponents,
): MarkdownRenderMode {
  if (typeof components.markdown === "function") return "markdown";
  if (typeof components.code === "function") return "code";
  return "plain";
}

export function MarkdownText({
  content,
  foregroundColor,
  mode = detectMarkdownRenderMode(),
  streaming = false,
}: MarkdownTextProps): React.ReactElement {
  const theme = activeTuiTheme();
  const textColor = foregroundColor ?? theme.markdownText;
  if (!content) {
    return h("text", { style: { fg: textColor } }, "");
  }

  const syntaxStyle = createMarkdownSyntaxStyle(theme);
  if (mode === "markdown") {
    if (syntaxStyle) {
      return h(process.platform === "win32" && content.length >= 1024 ? "reportMarkdown" : "markdown", {
        conceal: true,
        content,
        streaming,
        syntaxStyle,
      });
    }
    return h("text", { style: { fg: textColor } }, content);
  }

  if (mode === "code" && syntaxStyle) {
    return h("code", {
      conceal: true,
      content,
      drawUnstyledText: false,
      fg: textColor,
      filetype: "markdown",
      streaming,
      syntaxStyle,
    });
  }

  return h("text", { style: { fg: textColor } }, content);
}
