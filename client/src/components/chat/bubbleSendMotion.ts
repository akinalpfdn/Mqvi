/**
 * Move the typed text from the field to its final layout. Keep the real row in
 * flow throughout so scroll anchoring, confirmation and delivery share one node.
 * The temporary surface sits above the clipped viewport, inside this chat only.
 */
export function animateBubbleSend(body: HTMLElement, stack: HTMLElement, onDone: () => void): (() => void) | undefined {
  const chat = body.closest<HTMLElement>(".chat-area");
  const field = chat?.querySelector<HTMLTextAreaElement>(".input-area .input-box > textarea");
  const text = body.querySelector<HTMLElement>(".msg-text");
  if (!chat || !field || !text || !text.textContent || body.querySelector(".msg-attachments, .msg-gif-embed")) return;
  const from = field.getBoundingClientRect();
  if (!from.width || !body.offsetWidth) return;

  const surface = document.createElement("div");
  surface.className = "bubble-flight";
  surface.setAttribute("aria-hidden", "true");
  // No cloned links, attachment URLs, embedded controls, IDs or delivery marks.
  surface.textContent = Array.from(text.childNodes)
    .filter((node) => !(node instanceof Element && node.matches(".bubble-stamp, .msg-link-previews")))
    .map((node) => node.textContent).join("");
  if (!surface.textContent) return;
  body.dataset.sending = "";
  let motion: Animation | undefined;
  const lifts: Animation[] = [];

  function clear() {
    surface.remove();
    delete body.dataset.sending;
    onDone();
  }

  // The queue and composer clear can commit separately. Read the destination
  // after both and before the next paint, including any multiline height change.
  const frame = requestAnimationFrame(() => {
    if (!body.isConnected || !chat.contains(body)) return clear();
    const target = body.getBoundingClientRect();
    const host = chat.getBoundingClientRect();
    const startX = from.left - host.left - 8;
    const startY = from.top - host.top;
    const endX = target.left - host.left;
    const endY = target.top - host.top;
    const width = from.width + 16;
    const duration = 320;
    const easing = "cubic-bezier(.22,.7,.22,1)";
    const at = (x: number, y: number, w: number, h: number) => ({
      transform: `translate3d(${x}px,${y}px,0)`, width: w + "px", height: h + "px",
    });

    // Transforming the full stack promotes the entire history during a send.
    // Include rows just above the viewport that the initial shift brings into view.
    // Finish reading geometry before starting any of the animations.
    const row = body.closest<HTMLElement>("[data-side]");
    const viewport = stack.parentElement?.getBoundingClientRect();
    const shift = Math.min(row?.offsetHeight ?? target.height, viewport?.height ?? 0);
    const visible: Element[] = [];
    if (row?.previousElementSibling && viewport && shift > 0 && target.top <= viewport.bottom) {
      for (let item: Element | null = row; item; item = item.previousElementSibling) {
        if (item.getBoundingClientRect().bottom + shift <= viewport.top) break;
        visible.push(item);
      }
    }

    chat.append(surface);
    motion = surface.animate([
      { ...at(startX, startY, width, from.height), opacity: .38, offset: 0, easing },
      { ...at(endX - (endX - startX) * .12, startY + (endY - startY) * .29,
        target.width + (width - target.width) * .16, target.height), opacity: .95, offset: .43, easing },
      { ...at(endX, endY - 2, target.width, target.height), opacity: 1, offset: .84 },
      { ...at(endX, endY, target.width, target.height), opacity: 1 },
    ], { duration, fill: "both" });
    for (const item of visible) {
      lifts.push(item.animate([
        { transform: `translateY(${shift}px)` }, { transform: "none" },
      ], { duration: 240, easing }));
    }
    motion.onfinish = clear;
    motion.oncancel = clear;
  });
  return () => {
    cancelAnimationFrame(frame);
    if (motion) {
      motion.onfinish = motion.oncancel = null;
      motion.cancel();
    }
    for (const lift of lifts) lift.cancel();
    clear();
  };
}
