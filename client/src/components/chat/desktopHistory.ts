import type { ChatMessage } from "../../hooks/useChatContext";

type Anchor = { id: string; offset: number };
type ScrollPosition = {
  top: number;
  bottomKey?: string;
  anchor?: Anchor;
  distanceFromEnd?: number;
};

// Keyed by account, conversation type and channel. Never retain detached DOM nodes.
export const scrollPositions = new Map<string, ScrollPosition>();

// The stack's direct children are in reading order, including collapsed runs.
// Find the row crossing the viewport edge without scanning a whole long chat.
export function readingAnchor(stack: HTMLElement, top: number): Anchor | undefined {
  const children = stack.children;
  let low = 0;
  let high = children.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const child = children[mid];
    if (child instanceof HTMLElement && child.offsetTop <= top) low = mid + 1;
    else high = mid;
  }
  const row = children[Math.max(0, low - 1)];
  if (row instanceof HTMLElement && row.id && (row.offsetTop || row.offsetHeight)) {
    return { id: row.id, offset: row.offsetTop - top };
  }
}

export function restoredViewport(list: HTMLElement, saved: ScrollPosition) {
  const { anchor, distanceFromEnd } = saved;
  const row = anchor && document.getElementById(anchor.id);
  if (anchor && row && list.contains(row)) return { row, top: row.offsetTop - anchor.offset };
  return { top: distanceFromEnd === undefined ? saved.top : list.scrollHeight - list.clientHeight - distanceFromEnd };
}

// An open end includes appends and the local outbox.
type Range = { start: number; end?: number };
export const fullHistory: Range = { start: 0 };
const HISTORY_BATCH = 16;

export function initialHistory(
  messages: ChatMessage[], saved: ScrollPosition | undefined, bottomKey: string,
  isHidden: (msg: ChatMessage) => boolean,
): Range {
  const size = Math.max(32, Math.ceil(window.innerHeight / 36) + 4);
  if (messages.length <= size) return fullHistory;
  let start = messages.length;
  let end = messages.length;
  let above = size;
  if (saved && saved.bottomKey !== bottomKey) {
    const anchor = saved.anchor;
    // A changed tail while pinned uses the previous end as its reference,
    // not a visible start row. Preserve that exact restore path.
    if (!anchor || saved.bottomKey) return fullHistory;
    const index = messages.findIndex((msg) => "msg-" + msg.id === anchor.id);
    if (index < 0 || isHidden(messages[index])) return fullHistory;
    // Include context above the held row so its date header and grouping
    // don't change as earlier batches arrive. Leave a full viewport below.
    start = index;
    end = index;
    above = 8;
    let below = size;
    while (below && end < messages.length) {
      if (!isHidden(messages[end++])) below--;
    }
  }
  while (above && start > 0) {
    if (!isHidden(messages[--start])) above--;
  }
  return { start, end: end < messages.length ? end : undefined };
}

export function expandHistory(range: Range, count: number): Range {
  const after = range.end === undefined ? 0 : Math.max(0, count - range.end);
  const before = Math.min(range.start, HISTORY_BATCH - Math.min(after, HISTORY_BATCH / 2));
  const start = range.start - before;
  const end = range.end === undefined ? count : range.end + HISTORY_BATCH - before;
  return { start, end: end < count ? end : undefined };
}
