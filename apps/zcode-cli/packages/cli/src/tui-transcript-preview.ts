import type { TuiSubmitPromptResult } from "@zcode/tui";
import { thoughtPreview, toolPreview } from "@zcode/shared";

type Restored = NonNullable<TuiSubmitPromptResult["restoredMessages"]>;

// Clip before the CLI hands a long resume result to React. The store projection is read-only.
export function previewTranscript(messages: Restored): Restored {
  return messages.map((message) =>
    message.parts
      ? {
          ...message,
          parts: message.parts.map((part) => {
            if (part.type === "thought")
              return { ...part, ...thoughtPreview(part.text, part.contentCharCount) };
            if (part.type === "tool" && part.output)
              return { ...part, ...toolPreview(part.output, part.outputLineCount) };
            return part;
          }),
        }
      : message,
  );
}
