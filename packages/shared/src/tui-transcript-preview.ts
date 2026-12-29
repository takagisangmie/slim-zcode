// Display projections only. Never pass these clipped values to the model or persistence.
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function preview(value: string, bytes: number) {
  if (value.length <= bytes / 3) return value;
  // Decode a fresh prefix: a JS sliced string can retain the entire stdout backing store.
  const buffer = new Uint8Array(bytes);
  const { read, written } = encoder.encodeInto(value, buffer);
  return read === value.length ? value : decoder.decode(buffer.subarray(0, written));
}

export function thoughtPreview(text: string, contentCharCount = text.length) {
  return { text: preview(text, 16384), contentCharCount };
}

export function toolPreview(value: string, total?: number) {
  let count = 1;
  let end = value.length;
  for (let i = value.indexOf("\n"); i >= 0; i = value.indexOf("\n", i + 1)) {
    if (++count === 25) end = value[i - 1] === "\r" ? i - 1 : i;
  }
  // A line cap may have cut before the byte cap. Detach that prefix too.
  const head = preview(value.slice(0, end), 8192);
  const output =
    end < value.length && head.length === end ? decoder.decode(encoder.encode(head)) : head;
  return {
    output,
    outputLineCount: total ?? count,
    ...(output.length < end ? { outputClipped: true } : {}),
  };
}
