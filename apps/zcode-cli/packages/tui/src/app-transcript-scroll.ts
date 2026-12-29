import type { KeyEvent, MouseEvent, Renderable, ScrollBoxRenderable } from "@mbears/opentui-core";

// Keep fast composer redraws. Only wheel-driven changes to the transcript need
// throttling: a single viewport repaint can produce several KiB of VT output.
const WHEEL_FRAME_MS = 16;
const FIRST_FRAME_MS = 4;
const controllers = new WeakMap<Renderable, ReturnType<typeof transcriptScroll>>();

type View = Pick<ScrollBoxRenderable, "scrollTop" | "scrollHeight" | "isDestroyed"> & {
  viewport: { height: number };
  stickyScroll?: boolean;
};

export function transcriptScroll(view: View, clock = () => performance.now()) {
  let hooks: { earlier?: () => void; bottom?: () => void } = {};
  let anchor: { height: number; top: number } | undefined;
  let lastLoad = -Infinity;
  function connect(next: typeof hooks) {
    hooks = next;
  }

  function loading() {
    // A small batch can still fit the viewport and produce no resize event.
    if (anchor && clock() - lastLoad >= 120 && view.scrollHeight <= view.viewport.height)
      anchor = undefined;
    return !!anchor;
  }

  function loadEarlier() {
    if (view.isDestroyed || !hooks.earlier || loading() || clock() - lastLoad < 120) return;
    cancel();
    lastLoad = clock();
    anchor = { height: view.scrollHeight, top: view.scrollTop };
    hooks.earlier();
  }

  // Content emits resize after ScrollBox has recalculated its bars, before paint.
  function resized() {
    if (!anchor || view.isDestroyed) return;
    const delta = view.scrollHeight - anchor.height;
    if (delta <= 0) return;
    const top = anchor.top + delta;
    const sticky = view.stickyScroll;
    if (sticky) view.stickyScroll = false;
    view.scrollTop = top;
    if (sticky) view.stickyScroll = true;
    anchor = undefined;
  }

  function edge(up: boolean) {
    if (view.isDestroyed || loading()) return;
    if (up && view.scrollTop === 0) loadEarlier();
    if (!up && view.scrollTop >= clamp(view.scrollHeight)) hooks.bottom?.();
  }

  let lastTick = -Infinity;
  let lastFrame = -Infinity;
  let direction = 0;
  let step = 3;
  let pending = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clamp(value: number) {
    return Math.max(0, Math.min(value, view.scrollHeight - view.viewport.height));
  }

  function flush() {
    timer = undefined;
    if (view.isDestroyed) return;
    const up = direction < 0;
    const top = clamp(view.scrollTop + pending);
    pending = 0;
    lastFrame = clock();
    if (top !== view.scrollTop) view.scrollTop = top;
    edge(up);
  }

  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = 0;
    direction = 0;
    lastFrame = -Infinity;
  }

  function wheel(event: Pick<MouseEvent, "scroll" | "modifiers" | "stopPropagation">) {
    const scroll = event.scroll;
    if (!scroll || event.modifiers.shift || view.isDestroyed) return;
    if (scroll.direction !== "up" && scroll.direction !== "down") return;
    // The viewport receives the event before it bubbles to the scrollbox.
    // Stopping it here prevents the default one-line mutation on each tick.
    event.stopPropagation();
    const now = clock();
    const sign = scroll.direction === "up" ? -1 : 1;
    const gap = now - lastTick;
    const limit = Math.max(3, Math.min(6, Math.round(6 - gap / 25)));
    step = direction === sign ? Math.min(step + 1, limit) : 3;
    direction = sign;
    lastTick = now;
    pending = clamp(view.scrollTop + pending + sign * step * scroll.delta) - view.scrollTop;
    if (loading()) {
      pending = 0;
      return;
    }
    if (timer === undefined && pending === 0) edge(sign < 0);
    if (timer === undefined && pending !== 0) {
      // A fixed deadline rather than debounce: a sustained spin keeps moving.
      timer = setTimeout(flush, Math.max(FIRST_FRAME_MS, WHEEL_FRAME_MS - (now - lastFrame)));
    }
  }

  function navigate(name: string) {
    cancel();
    if (name === "end") anchor = undefined;
    if (loading()) return;
    const page = Math.max(1, view.viewport.height - 1);
    if (name === "home") view.scrollTop = 0;
    else if (name === "end") view.scrollTop = clamp(view.scrollHeight);
    else view.scrollTop = clamp(view.scrollTop + (name === "pageup" ? -page : page));
    edge(name === "pageup" || name === "home");
  }

  return { wheel, cancel, navigate, connect, loadEarlier, resized, edge };
}

export function bindTranscriptScroll(box: ScrollBoxRenderable | null) {
  if (!box) return;
  const existing = controllers.get(box);
  if (existing) return existing;
  const controller = transcriptScroll(box);
  controllers.set(box, controller);
  // Other platforms keep OpenTUI's native wheel step and fractional accumulator.
  box.viewport.onMouseScroll =
    process.platform === "win32"
      ? controller.wheel
      : (event) => {
          const dir = event.scroll?.direction;
          if (!event.modifiers.shift && (dir === "up" || dir === "down"))
            queueMicrotask(() => controller.edge(dir === "up"));
        };
  box.content?.on("resize", controller.resized);
  const atBottom = () => controller.edge(false);
  box.verticalScrollBar?.on("change", atBottom);
  box.once("destroyed", () => {
    controller.cancel();
    box.content?.off("resize", controller.resized);
    box.verticalScrollBar?.off("change", atBottom);
  });
  return controller;
}

export function handleTranscriptNavigation(
  root: Pick<Renderable, "findDescendantById">,
  key: Pick<KeyEvent, "name" | "ctrl" | "meta" | "shift">,
  draft: string,
): boolean {
  if (key.ctrl || key.meta || key.shift) return false;
  const edge = (key.name === "home" || key.name === "end") && !draft;
  if (!edge && key.name !== "pageup" && key.name !== "pagedown") return false;
  const box = root.findDescendantById("main-transcript");
  const controller = box && controllers.get(box);
  if (!controller) return false;
  controller.navigate(key.name);
  return true;
}
