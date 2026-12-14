// Measure once before the keyboard or its replacement gives space back to chat.
// Only the part beyond the scrollable gap moves a reader's current message.
export function chatLiftLayout(field: HTMLElement) {
  const area = field.closest(".chat-area");
  const list = area?.querySelector<HTMLElement>(".phone-bubbles");
  const viewport = list?.parentElement;
  if (!area || !list || !viewport) return null;
  const gap = Math.max(0, list.scrollHeight - list.clientHeight - list.scrollTop);
  const layers: HTMLElement[] = [];
  for (const child of [...area.children, ...viewport.children]) {
    if (child instanceof HTMLElement && child.matches(".phone-composer, .typing-indicator, .phone-jump-latest, .mention-nav-fab")) {
      layers.push(child);
    }
  }
  return { list, layers, gap: gap < 20 ? 0 : gap };
}
