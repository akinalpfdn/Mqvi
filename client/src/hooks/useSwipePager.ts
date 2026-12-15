import { useLayoutEffect, useRef, useState, type TouchEvent } from "react";
import { flushSync } from "react-dom";

type Drag = {
  startX: number;
  startY: number;
  width: number;
  distance: number;
  step: number;
};

// Both pages share a track. A drag only mounts the neighbour when the direction
// becomes clear. Further touch moves translate the track without re-rendering lists.
export function useSwipePager(
  index: number, count: number, enabled: boolean, onSelect: (next: number) => void,
  blocked?: () => boolean,
  // Fractional pages relative to the selected index. Null hands control back to the selection.
  onDrag?: (offset: number | null) => void,
) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const animation = useRef<Animation | null>(null);
  const [neighbor, setNeighbor] = useState<number | null>(null);
  // A detail or drawer can interrupt a slide before its finish event.
  if (!enabled && neighbor !== null) setNeighbor(null);

  useLayoutEffect(() => {
    const element = track.current;
    return () => {
      if (drag.current?.step) onDrag?.(null);
      drag.current = null;
      if (element) element.style.transform = "";
      animation.current?.cancel();
      animation.current = null;
    };
  }, [enabled, onDrag]);

  function settle(next: number, timing?: KeyframeAnimationOptions) {
    const element = track.current;
    const gesture = drag.current;
    drag.current = null;
    if (gesture?.step) onDrag?.(null);
    if (!element) return;
    animation.current?.cancel();
    animation.current = null;
    element.style.transform = "";

    // On commit the incoming page becomes the centre one. Offset the track by
    // one width so the first animation frame is exactly where the finger left it.
    const step = Math.sign(next - index);
    const width = gesture?.width ?? element.clientWidth;
    const remaining = (gesture?.distance ?? 0) + step * width;
    if (remaining && element.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (step) setNeighbor(index);
      const slide = element.animate([
        { transform: "translate3d(" + remaining + "px,0,0)" },
        { transform: "translate3d(0,0,0)" },
      ], timing ?? { duration: 120 + 120 * Math.abs(remaining) / width, easing: "cubic-bezier(.2,.75,.2,1)" });
      animation.current = slide;
      slide.onfinish = () => {
        if (animation.current !== slide) return;
        animation.current = null;
        setNeighbor(null);
      };
    } else {
      setNeighbor(null);
    }
    if (step) onSelect(next);
  }

  function cancel() {
    if (drag.current) settle(index);
  }

  function start(event: TouchEvent<HTMLDivElement>) {
    const target = event.target;
    if (!enabled || event.touches.length !== 1 || blocked?.() ||
      !(target instanceof Element) || !event.currentTarget.contains(target) ||
      target.closest('input, textarea, select, [contenteditable], [role="slider"], [role="tablist"]')) {
      cancel();
      return;
    }
    const { clientX, clientY } = event.touches[0];
    drag.current = {
      startX: clientX, startY: clientY, width: event.currentTarget.clientWidth || window.innerWidth,
      distance: 0, step: 0,
    };
  }

  function move(event: TouchEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (event.touches.length !== 1 || blocked?.() || !enabled) return cancel();
    const dx = event.touches[0].clientX - d.startX;
    const dy = Math.abs(event.touches[0].clientY - d.startY);
    if (!d.step) {
      if (Math.max(Math.abs(dx), dy) < 8) return;
      if (dy >= Math.abs(dx)) {
        drag.current = null;
        return;
      }
      animation.current?.cancel();
      animation.current = null;
    }
    const step = -Math.sign(dx);
    const valid = index + step >= 0 && index + step < count;
    if (step && step !== d.step) {
      d.step = step;
      // Mount before moving the current page, including when the finger reverses.
      flushSync(() => setNeighbor(valid ? index + step : null));
    }
    d.distance = valid ? Math.max(-d.width, Math.min(d.width, dx)) : 0;
    event.currentTarget.style.transform = "translate3d(" + d.distance + "px,0,0)";
    onDrag?.(-d.distance / d.width);
  }

  function end(event: TouchEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (!d.step) {
      drag.current = null;
      return;
    }
    if (!enabled || event.touches.length || blocked?.()) return cancel();
    const release = event.changedTouches[0];
    const dx = release ? release.clientX - d.startX : d.distance;
    const commit = Math.abs(dx) >= 56 && Math.sign(dx) === Math.sign(d.distance);
    settle(commit ? index + d.step : index);
  }

  return {
    track, neighbor,
    select: (next: number, timing?: KeyframeAnimationOptions) => {
      if (enabled && next !== index) settle(next, timing);
    },
    handlers: { onTouchStart: start, onTouchMove: move, onTouchEnd: end, onTouchCancel: cancel },
  };
}
