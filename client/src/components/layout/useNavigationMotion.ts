import { useLayoutEffect, useRef } from "react";

export const navigationSlide = { duration: 480, easing: "ease-in-out" } as const;
export const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Sample the damped spring from Motion Lab once. The compositor plays it on the SVG alone.
const iconBounce = Array.from({ length: 17 }, (_, frame) => {
  const t = frame / 16;
  const rebound = Math.sin(2 * Math.PI * t) * (1 - t);
  return { transform: `translateY(${-6 * rebound}px) scale(${1 + .28 * rebound})` };
});

export function useNavigationBounce(selected: number) {
  const activeIcon = useRef<SVGSVGElement>(null);
  const previous = useRef(selected);
  useLayoutEffect(() => {
    if (previous.current === selected) return;
    previous.current = selected;
    if (reducedMotion()) return;
    const bounce = activeIcon.current?.animate?.(iconBounce, 560);
    return () => bounce?.cancel();
  }, [selected]);

  return activeIcon;
}

// The desktop pill already spans the label. Limit its extra width to the
// distance travelled so the stretched ends stay inside the sidebar.
export function stretchNavigationPill(pill: Element, steps: number, from?: DOMRect) {
  const travel = steps === 1 ? .7 : .9;
  let offset = 0;
  let initial = 1;
  let peak = 1 + travel;
  if (from) {
    const target = pill.getBoundingClientRect();
    if (!target.width || !from.width) return;
    offset = from.left - target.left + (from.width - target.width) / 2;
    initial = from.width / target.width;
    peak = 1 + travel * Math.min(1, Math.abs(offset) / target.width);
  }
  return pill.animate?.([
    { transform: `translateX(${offset}px) scaleX(${initial})`, easing: navigationSlide.easing },
    { transform: `translateX(${offset / 2}px) scaleX(${peak})`, easing: navigationSlide.easing },
    { transform: "translateX(0px) scaleX(1)" },
  ], navigationSlide.duration);
}
