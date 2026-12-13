import { useLayoutEffect, useRef, type ReactNode, type TouchEvent } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";
import { BackPriority, hasBackLayer } from "../../utils/backStack";
import { getCapacitorPlatform } from "../../utils/constants";

type Drag = { x: number; y: number; width: number; distance: number };

export default function MobilePage({ children, onBack, priority = BackPriority.Page }: {
  children: ReactNode;
  onBack: () => void;
  priority?: number;
}) {
  useBackHandler(onBack, true, priority);
  const drag = useRef<Drag | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const host = pageRef.current?.closest<HTMLElement>(".phone-content, .phone-stack");
    stack.current = host ?? null;
    return () => { host?.style.removeProperty("--phone-reveal"); };
  }, []);

  function finish(page: HTMLElement, commit: boolean) {
    const gesture = drag.current;
    drag.current = null;
    stack.current?.style.removeProperty("--phone-reveal");
    if (!gesture?.distance) return;
    page.style.transform = "";
    if (commit && !hasBackLayer()) {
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
    if (getCapacitorPlatform() === "android" || e.touches.length !== 1 || hasBackLayer()
      || !page.contains(e.target as Node)) return;
    const { clientX: x, clientY: y } = e.touches[0];
    const { left, width } = page.getBoundingClientRect();
    if (x - left <= 24 && width > 0) drag.current = { x, y, width, distance: 0 };
  }

  function move(e: TouchEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (e.touches.length !== 1 || hasBackLayer()) return finish(e.currentTarget, false);
    const dx = e.touches[0].clientX - d.x;
    const dy = Math.abs(e.touches[0].clientY - d.y);
    if (!d.distance) {
      if (Math.max(Math.abs(dx), dy) < 8) return;
      if (dx <= dy) return finish(e.currentTarget, false);
      e.currentTarget.getAnimations?.().forEach((animation) => animation.cancel());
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
        if (d) finish(e.currentTarget, d.distance >= d.width * 0.3);
      }}
      onTouchCancel={(e) => finish(e.currentTarget, false)}
    >
      {children}
    </div>
  );
}
