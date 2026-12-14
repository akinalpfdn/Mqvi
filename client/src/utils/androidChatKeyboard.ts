/**
 * MainActivity sends the IME height above the navigation bar. During a phone chat
 * animation keep the full-size viewport clipped by its parent and move just the
 * scroll layer and composer. No inherited style writes or row reads per frame.
 * All other fields (including the emoji drawer) use the normal root inset.
 */
export function androidChatKeyboard() {
  let field: HTMLElement | null = null;
  let motion: ReturnType<typeof prepare> = null;

  function stop() {
    motion?.clear();
    motion = null;
    field = null;
  }

  function begin(showing: boolean) {
    // Android may have blurred the textarea by willHide. A reversal may start
    // without the superseded animation ever sending its resting frame.
    const active = document.activeElement;
    const target = !showing && active === document.body ? field : active;
    const next = target?.closest<HTMLElement>(".phone-composer, .phone-dm-search") ?? null;
    // Keep the exact last frame until the reversing IME supplies a new one.
    if (motion && next === field && next?.isConnected && !next.querySelector(".phone-picker-slot")) return;
    motion?.clear();
    motion = null;
    field = next;
    if (!field?.isConnected || field.querySelector(".phone-picker-slot")) return;
    motion = prepare(field, showing);
  }

  function frame(event: Event) {
    if (!event.cancelable) {
      motion?.clear();
      motion = null;
      return;
    }
    if (!motion || !field) return;
    const inset = (event as CustomEvent<number>).detail;
    const active = document.activeElement;
    if (!Number.isFinite(inset) || inset < 0 || !field.isConnected ||
        (active && active !== document.body && !field.contains(active)) ||
        field.querySelector(".phone-picker-slot") || !motion.move(inset)) {
      stop();
      return;
    }
    event.preventDefault();
  }

  return { begin, frame, stop };
}

function prepare(field: HTMLElement, showing: boolean) {
  const area = field.closest(".chat-area");
  const list = area?.querySelector<HTMLElement>(".phone-bubbles");
  const viewport = list?.parentElement;
  if (!area || !list || !viewport) return null;

  const root = document.documentElement.style;
  const applied = parseFloat(root.getPropertyValue("--keyboard-inset")) || 0;
  // Changes between two nonzero keyboard sizes keep the normal layout path.
  if (showing && applied > 0) return null;
  const gap = Math.max(0, list.scrollHeight - list.clientHeight - list.scrollTop);
  const pinned = gap < 20;
  // Growing the viewport can clamp scrollTop near the end. Compensate for
  // precisely that distance; a reader further up keeps the same top row.
  const shift = pinned ? 0 : showing ? Infinity : gap;
  // Search stays at the top while the visible conversation follows the IME.
  const layers: HTMLElement[] = [];
  for (const child of [...area.children, ...viewport.children]) {
    if (child instanceof HTMLElement && child.matches(".phone-composer, .typing-indicator, .phone-jump-latest, .mention-nav-fab")) {
      layers.push(child);
    }
  }

  for (const layer of [list, ...layers]) layer.style.willChange = "translate";
  const move = (px: number) => {
    if (!list.isConnected) return false;
    const lift = Math.max(0, px - shift);
    list.style.translate = lift ? `0 -${lift}px` : "";
    list.style.clipPath = lift < px ? `inset(0 0 ${px - lift}px)` : "";
    for (const layer of layers) layer.style.translate = `0 -${px}px`;
    return true;
  };
  const clear = () => {
    for (const layer of [list, ...layers]) layer.style.willChange = "";
    list.style.translate = "";
    list.style.clipPath = "";
    for (const layer of layers) layer.style.translate = "";
  };

  if (applied) {
    // Expand once before a fall and cover that change before the next paint.
    root.setProperty("--keyboard-inset", "0px");
    move(applied);
  }
  return { move, clear };
}
