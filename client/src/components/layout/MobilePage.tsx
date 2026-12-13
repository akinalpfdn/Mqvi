import { useContext, useLayoutEffect, useRef, type ReactNode, type TouchEvent } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";
import { BackPriority, hasBackLayer } from "../../utils/backStack";
import { getCapacitorPlatform } from "../../utils/constants";

import { MemberDrawerPull } from "./memberDrawerPull";

type Drag = { direction?: "back" | "members"; x: number; y: number; width: number; distance: number };

export default function MobilePage({ children, onBack, onSwipeLeft, swipeBackAnywhere, priority = BackPriority.Page }: {
  children: ReactNode;
  onBack: () => void;
  priority?: number;
  swipeBackAnywhere?: boolean;
  onSwipeLeft?: () => void;
}) {
  useBackHandler(onBack, true, priority);
  // A nested page blocks the conversation gesture, but can itself slide under the finger.
  const blocked = () => hasBackLayer(priority === BackPriority.Settings ? BackPriority.Layer : swipeBackAnywhere ? BackPriority.Overlay : undefined);
  const pullMembers = useContext(MemberDrawerPull);
  const drag = useRef<Drag | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const host = pageRef.current?.closest<HTMLElement>(".phone-content, .phone-stack");
    stack.current = host ?? pageRef.current?.closest<HTMLElement>(".phone-settings")?.parentElement ?? null;
    return () => {
      stack.current?.style.removeProperty("--phone-reveal");
      if (drag.current?.direction === "members") pullMembers(0);
    };
  }, [pullMembers]);

  function finish(page: HTMLElement, commit: boolean) {
    const gesture = drag.current;
    drag.current = null;
    stack.current?.style.removeProperty("--phone-reveal");
    if (gesture?.direction === "members") {
      pullMembers(0);
      if (commit && !blocked()) onSwipeLeft?.();
      return;
    }
    if (!gesture?.distance) return;
    page.style.transform = "";
    if (commit && !blocked()) {
      onBack();
    } else if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      page.animate?.([{ transform: "translateX(" + gesture.distance + "px)" }, { transform: "none" }], {
        duration: 150, easing: "ease-out",
      });
    }
  }

  function start(e: TouchEvent<HTMLDivElement>) {
    const page = e.currentTarget;
    if (drag.current) finish(page, false);
    const target = e.target;
    if (e.touches.length !== 1 || blocked() || !(target instanceof Element) || !page.contains(target)
      || target.closest('input, textarea, select, [contenteditable], [role="slider"]')) return;
    const { clientX: x, clientY: y } = e.touches[0];
    const { left, width } = page.getBoundingClientRect();
    const edge = x - left <= 24;
    if (getCapacitorPlatform() === "android" && edge) return;
    if (swipeBackAnywhere || onSwipeLeft || (edge && width > 0)) {
      drag.current = { x, y, width: width || window.innerWidth, distance: 0 };
    }
  }

  function move(e: TouchEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (e.touches.length !== 1 || blocked() || e.currentTarget.closest("[inert]")) return finish(e.currentTarget, false);
    const dx = e.touches[0].clientX - d.x;
    const dy = Math.abs(e.touches[0].clientY - d.y);
    if (!d.direction) {
      if (Math.max(Math.abs(dx), dy) < 8) return;
      if (Math.abs(dx) <= dy * 1.2 || (dx < 0 && !onSwipeLeft)) return finish(e.currentTarget, false);
      d.direction = dx < 0 ? "members" : "back";
      e.currentTarget.getAnimations?.().forEach((animation) => animation.cancel());
    }
    if (d.direction === "members") {
      d.distance = Math.max(0, -dx);
      pullMembers(d.distance);
      return;
    }
    d.distance = Math.min(d.width, Math.max(0, dx));
    stack.current?.style.setProperty("--phone-reveal", d.distance + "px");
    e.currentTarget.style.transform = d.distance ? "translateX(" + d.distance + "px)" : "";
  }

  return (
    <div
      ref={pageRef}
      className="phone-page"
      onTouchStart={start}
      onTouchMove={move}
      onTouchEnd={(e) => {
        const d = drag.current;
        if (!d) return;
        const threshold = onSwipeLeft || swipeBackAnywhere ? Math.min(88, d.width * 0.24) : d.width * 0.3;
        finish(e.currentTarget, !e.currentTarget.closest("[inert]") && d.distance >= threshold);
      }}
      onTouchCancel={(e) => finish(e.currentTarget, false)}
    >
      {children}
    </div>
  );
}
