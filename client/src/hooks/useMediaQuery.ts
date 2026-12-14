/**
 * useMediaQuery — Reactive CSS media query hook.
 *
 * Uses window.matchMedia() — only re-renders on breakpoint transitions.
 * SSR-safe: returns false if window is undefined.
 */

import { useMemo, useSyncExternalStore } from "react";

function useMediaQuery(query: string): boolean {
  // All consumers read the same viewport during a rotation, including a change
  // between render and listener registration.
  const media = useMemo(() => {
    const list = typeof window === "undefined" ? null : window.matchMedia?.(query);
    return {
      read: () => list?.matches ?? false,
      subscribe(notify: () => void) {
        list?.addEventListener("change", notify);
        return () => list?.removeEventListener("change", notify);
      },
    };
  }, [query]);
  return useSyncExternalStore(media.subscribe, media.read, () => false);
}

// Keep in sync with globals.css. Include landscape phones and portrait touch tablets
// without switching a mouse-driven desktop at tablet widths.
export const MOBILE_LAYOUT_QUERY = "(max-width: 768px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (orientation: portrait) and (max-width: 1024px)";

function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_LAYOUT_QUERY);
}

/** Tablet landscape (includes 768px) */
function useIsTablet(): boolean {
  return useMediaQuery("(max-width: 1024px)");
}

/**
 * Primary pointer is coarse — a real touch device, not a narrow desktop window.
 * Gates affordances that depend on the input method rather than the viewport: a soft
 * keyboard has no Shift+Enter, so those surfaces need an explicit submit button.
 */
function useIsTouch(): boolean {
  return useMediaQuery("(pointer: coarse)");
}

export { useMediaQuery, useIsMobile, useIsTablet, useIsTouch };
