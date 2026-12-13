import { useRef, type TouchEvent } from "react";
import type { LongPressHandlers } from "../../hooks/useLongPress";
import { BackPriority, hasBackLayer } from "../../utils/backStack";

type Pull = { x: number; y: number; body: HTMLElement; distance: number; moving: boolean };

const THRESHOLD = 56;

// The page owns the first 24px. Only a rightward drag across the
// message row may claim a reply. Vertical scrolling and native controls keep priority.
export function useSwipeReply(enabled: boolean, hold: LongPressHandlers, reply: () => void) {
  const pull = useRef<Pull | null>(null);

  function finish(commit: boolean) {
    const drag = pull.current;
    pull.current = null;
    if (!drag?.moving) return;
    const { body, distance } = drag;
    body.style.translate = "";
    delete body.dataset.replyPull;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      body.animate?.([{ translate: distance + "px" }, { translate: "0px" }], { duration: 160, easing: "ease-out" });
    }
    if (commit && enabled && distance >= THRESHOLD && !hasBackLayer(BackPriority.Layer)) reply();
  }

  function cancel() {
    finish(false);
    hold.onTouchCancel();
  }

  function start(e: TouchEvent<HTMLElement>) {
    cancel();
    if (!enabled || e.touches.length !== 1 || hasBackLayer(BackPriority.Layer)) return;
    const target = e.target;
    if (!(target instanceof Element) || !e.currentTarget.contains(target) ||
        target.closest('input, textarea, audio, video, [role="slider"], .msg-reactions, .msg-edit-area')) return;
    const touch = e.touches[0];
    const page = e.currentTarget.closest(".phone-page");
    if (touch.clientX - (page?.getBoundingClientRect().left ?? 0) <= 24) return;
    hold.onTouchStart(e);
    const body = e.currentTarget.querySelector<HTMLElement>(":scope > .msg-row > .msg-body");
    if (body) pull.current = { x: touch.clientX, y: touch.clientY, body, distance: 0, moving: false };
  }

  function move(e: TouchEvent<HTMLElement>) {
    if (e.touches.length !== 1) return cancel();
    hold.onTouchMove(e);
    // A long press may have opened the sheet. Let it consume the finger lift.
    if (hasBackLayer(BackPriority.Layer)) return finish(false);
    const drag = pull.current;
    if (!drag) return;
    const dx = e.touches[0].clientX - drag.x;
    const dy = Math.abs(e.touches[0].clientY - drag.y);
    if (!drag.moving) {
      if (Math.max(Math.abs(dx), dy) < 8) return;
      hold.onTouchCancel();
      if (dx <= dy * 1.2) return finish(false);
      drag.moving = true;
    }
    drag.distance = Math.max(0, Math.min(dx, THRESHOLD) + Math.min(22, Math.max(0, dx - THRESHOLD) * .25));
    drag.body.style.translate = drag.distance + "px";
    drag.body.dataset.replyPull = drag.distance >= THRESHOLD ? "ready" : "pulling";
  }

  function end(e: TouchEvent<HTMLElement>) {
    if (pull.current?.moving) e.preventDefault();
    hold.onTouchEnd(e);
    finish(!e.touches.length);
  }

  return { onTouchStart: start, onTouchMove: move, onTouchCancel: cancel, onTouchEnd: end, onContextMenu: hold.onContextMenu };
}
