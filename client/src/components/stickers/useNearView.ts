import { useEffect, useState, type RefObject } from "react";

/** What scrolls stickers: a chat, a picker, a dialog. */
const SCROLLERS = ".messages-scroll, .gif-picker-body, .modal-body, .mobile-bottom-sheet";
/** Loaded a little before it scrolls into view. */
const MARGIN = "200px 0px";

/**
 * Whether the element is in its scroller's view or close to it. With `leaves` it turns false again when it goes, so a
 * moving picture stops; without, it stays true once seen.
 */
export function useNearView(target: RefObject<HTMLElement | null>, leaves: boolean): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    const element = target.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const isNear = entries[entries.length - 1].isIntersecting;
      if (isNear || leaves) setNear(isNear);
      if (isNear && !leaves) observer.disconnect();
    }, { root: element.closest(SCROLLERS), rootMargin: MARGIN });
    observer.observe(element);
    return () => observer.disconnect();
  }, [target, leaves]);

  return near;
}
