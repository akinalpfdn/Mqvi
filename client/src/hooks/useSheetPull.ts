import { useEffectEvent, useLayoutEffect, useRef } from "react";

function canPull(target: EventTarget | null, sheet: HTMLElement) {
  if (!(target instanceof Element) || target.closest('input, textarea, select, em-emoji-picker, [contenteditable], [role="slider"], .sticker-sortable')) return false;
  // Check nested scrollers too. A gesture that starts partway down a list
  // belongs to that list for its entire lifetime, even after reaching the top.
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
    if (el === sheet) return true;
  }
  return false;
}

export function useSheetPull(isOpen: boolean, onClose: () => void, liftChat = false) {
  const ref = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const slideOut = useRef<(() => void) | null>(null);
  const dismiss = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!isOpen || !ref.current) return;
    const sheet = ref.current;
    const backdrop = backdropRef.current;
    let start: Touch | undefined;
    let startedAt = 0;
    let distance = 0;
    let height = 0;
    let closing: Animation | undefined;

    const chat = liftChat ? document.querySelector<HTMLElement>(".phone-stack > .phone-page") : null;
    const handle = backdrop && sheet.querySelector<HTMLElement>(".mobile-bottom-sheet-handle");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    function reveal(progress: number) {
      if (reduced) return;
      if (handle) handle.style.scale = String(1 + .5 * Math.sin(progress * Math.PI));
      if (chat) {
        chat.style.scale = String(1 - progress * .035);
        chat.style.translate = "0 " + (-14 * progress) + "px";
      }
    }
    if (chat && !reduced) {
      chat.dataset.sheetDepth = "";
      reveal(1);
    }

    let frame: number | undefined;
    function cancelFrame() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    }

    function paint() {
      frame = undefined;
      sheet.style.transform = `translateY(${distance}px)`;
      const progress = 1 - distance / height;
      if (backdrop) backdrop.style.opacity = String(progress);
      reveal(progress);
    }

    function reset() {
      cancelFrame();
      start = undefined;
      distance = 0;
      sheet.style.transform = "";
      if (backdrop) backdrop.style.opacity = "";
      delete sheet.dataset.dragging;
      if (backdrop) delete backdrop.dataset.dragging;
      if (chat) delete chat.dataset.pulling;
      if (handle) handle.style.scale = "";
      if (chat) reveal(1);
    }

    function begin(event: TouchEvent) {
      if (closing) return;
      if (event.touches.length !== 1 || !canPull(event.target, sheet)) return reset();
      start = event.touches[0];
      startedAt = event.timeStamp;
      height = sheet.offsetHeight || window.innerHeight;
    }

    function move(event: TouchEvent) {
      if (!start) return;
      if (event.touches.length !== 1 || !event.cancelable) return reset();
      const finger = event.touches[0];
      const dy = finger.clientY - start.clientY;
      const first = !sheet.hasAttribute("data-dragging");
      if (first) {
        const dx = Math.abs(finger.clientX - start.clientX);
        if (Math.max(dx, Math.abs(dy)) < 6) return;
        if (dy <= dx) return reset();
        // Don't restart the entrance animation when a short pull springs back.
        sheet.style.animation = "none";
        sheet.dataset.dragging = "";
        if (backdrop) {
          backdrop.style.animation = "none";
          backdrop.dataset.dragging = "";
        }
        if (chat) chat.dataset.pulling = "";
      }
      event.preventDefault();
      distance = Math.max(0, Math.min(dy, height));
      // Keep initial contact immediate. Coalesce subsequent full-chat transforms.
      if (first || !chat || reduced) paint();
      else frame ??= requestAnimationFrame(paint);
    }

    function end(event: TouchEvent) {
      if (!start || !sheet.hasAttribute("data-dragging")) {
        start = undefined;
        return;
      }
      event.preventDefault();
      start = undefined;
      const threshold = Math.min(112, Math.max(56, height * 0.25));
      const flick = distance >= 40 && distance / Math.max(1, event.timeStamp - startedAt) > 0.65;
      if (!flick && distance < threshold) return reset();
      slide();
    }

    function slide() {
      if (closing) return;
      if (frame !== undefined) {
        cancelFrame();
        paint();
      }
      // Some parents unmount immediately on close. Finish sliding before notifying them.
      if (!sheet.animate || (!distance && !sheet.offsetHeight) || reduced) {
        dismiss();
        return;
      }
      if (chat) delete chat.dataset.pulling;
      reveal(0);
      const from = sheet.style.transform || getComputedStyle(sheet).transform || "none";
      sheet.dataset.dragging = "";
      sheet.style.transform = "translateY(100%)";
      sheet.style.animation = "none";
      if (backdrop) sheet.inert = true;
      if (backdrop) {
        delete backdrop.dataset.dragging;
        backdrop.style.animation = "none";
        backdrop.style.opacity = "0";
      }
      closing = sheet.animate([{ transform: from }, { transform: "translateY(100%)" }],
        { duration: 180, easing: "ease-out" });
      closing.onfinish = closing.oncancel = () => dismiss();
    }

    slideOut.current = slide;

    // React delegates passive touchmove listeners. Only cancel the native scroll
    // after a downward pull wins the gesture.
    sheet.addEventListener("touchstart", begin, { passive: true });
    sheet.addEventListener("touchmove", move, { passive: false });
    sheet.addEventListener("touchend", end, { passive: false });
    sheet.addEventListener("touchcancel", reset);
    return () => {
      sheet.removeEventListener("touchstart", begin);
      sheet.removeEventListener("touchmove", move);
      sheet.removeEventListener("touchend", end);
      sheet.removeEventListener("touchcancel", reset);
      if (closing) {
        if (backdrop && sheet.classList.contains("open")) sheet.inert = false;
        closing.onfinish = closing.oncancel = null;
        closing.cancel();
      }
      slideOut.current = null;
      reset();
      if (chat && !reduced) {
        chat.style.scale = "";
        chat.style.translate = "";
        delete chat.dataset.sheetDepth;
      }
      if (backdrop) backdrop.style.animation = "";
      sheet.style.animation = "";
    };
  }, [isOpen, liftChat]);
  return { sheet: ref, backdrop: backdropRef, slideOut: () => slideOut.current?.() };
}
