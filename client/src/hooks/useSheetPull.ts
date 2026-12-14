import { useEffectEvent, useLayoutEffect, useRef } from "react";

function canPull(target: EventTarget | null, sheet: HTMLElement) {
  if (!(target instanceof Element) || target.closest('input, textarea, select, em-emoji-picker, [contenteditable], [role="slider"]')) return false;
  // Check nested scrollers too. A gesture that starts partway down a list
  // belongs to that list for its entire lifetime, even after reaching the top.
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
    if (el === sheet) return true;
  }
  return false;
}

export function useSheetPull(isOpen: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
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

    function reset() {
      start = undefined;
      distance = 0;
      sheet.style.transform = "";
      if (backdrop) backdrop.style.opacity = "";
      delete sheet.dataset.dragging;
      if (backdrop) delete backdrop.dataset.dragging;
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
      if (!sheet.hasAttribute("data-dragging")) {
        const dx = Math.abs(finger.clientX - start.clientX);
        if (Math.max(dx, Math.abs(dy)) < 6) return;
        if (dy <= dx) return reset();
        // Don't restart the entrance animation when a short pull springs back.
        sheet.style.animation = "none";
        sheet.dataset.dragging = "";
        if (backdrop) backdrop.dataset.dragging = "";
      }
      event.preventDefault();
      distance = Math.max(0, Math.min(dy, height));
      sheet.style.transform = `translateY(${distance}px)`;
      if (backdrop) backdrop.style.opacity = String(1 - distance / height);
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
      // Some parents unmount immediately on close. Finish sliding before notifying them.
      if (!sheet.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        dismiss();
        return;
      }
      const from = sheet.style.transform;
      sheet.style.transform = "translateY(100%)";
      if (backdrop) delete backdrop.dataset.dragging;
      if (backdrop) backdrop.style.opacity = "0";
      closing = sheet.animate([{ transform: from }, { transform: "translateY(100%)" }],
        { duration: 180, easing: "ease-out" });
      closing.onfinish = () => dismiss();
    }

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
        closing.onfinish = null;
        closing.cancel();
      }
      reset();
      sheet.style.animation = "";
    };
  }, [isOpen]);
  return { sheet: ref, backdrop: backdropRef };
}
