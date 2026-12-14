import { useLayoutEffect, useRef, type PointerEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { MediaPreview } from "./MediaStrip";
import type { GalleryControls } from "./mediaContext";
import type { usePhotoMotion } from "./usePhotoMotion";

type Drag = { x: number; y: number; axis?: "x" | "y"; returning?: boolean };
type Props = {
  gallery?: GalleryControls;
  zoom: RefObject<{ state: { scale: number } } | null>;
  touch: boolean;
  close: () => void;
  motion?: ReturnType<typeof usePhotoMotion>;
  children: ReactNode;
};

export default function MediaStage({ gallery, zoom, touch, close, motion, children }: Props) {
  const { t } = useTranslation("viewer");
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Set<number>());
  const plane = useRef<HTMLDivElement>(null);
  const nextFrame = useRef(0);
  const dismiss = useRef<number | undefined>(undefined);
  const active = gallery?.entries[gallery.index]?.attachment.id;
  const previous = gallery && gallery.index > 0;
  const next = gallery && gallery.index + 1 < gallery.entries.length;
  const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useLayoutEffect(() => {
    const el = plane.current;
    if (!el) return;
    el.style.transition = "";
    el.style.transform = "";
    el.style.opacity = "";
    if (nextFrame.current && !reduced()) {
      el.animate?.([{ transform: "translateX(" + nextFrame.current + "px)" }, { transform: "none" }],
        { duration: 175, easing: "ease-out" });
    }
    nextFrame.current = 0;
    dismiss.current = undefined;
    drag.current = null;
    return () => window.clearTimeout(dismiss.current);
  }, [active]);

  function reset() {
    if (drag.current?.returning) motion?.restore();
    drag.current = null;
    const el = plane.current;
    if (!el) return;
    el.style.transition = reduced() ? "" : "transform .18s ease-out, opacity .18s ease-out";
    el.style.transform = "";
    el.style.opacity = "";
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!touch || e.button !== 0 || dismiss.current != null || motion?.closing()) return;
    pointers.current.add(e.pointerId);
    if (pointers.current.size > 1) {
      motion?.interrupt();
      return reset();
    }
    if ((zoom.current?.state.scale ?? 1) > 1.01) return;
    // Leave seeking, volume and fullscreen to native video controls.
    if (e.target instanceof HTMLVideoElement) {
      const { height, bottom } = e.target.getBoundingClientRect();
      if (height > 0 && e.clientY > bottom - 60) return;
    }
    drag.current = { x: e.clientX, y: e.clientY };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    const el = plane.current;
    if (!start || !el) return;
    if ((zoom.current?.state.scale ?? 1) > 1.01) return reset();
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!start.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
      start.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (start.axis === "x" && !gallery) return reset();
      if (start.axis === "x" || dy < 0) {
        start.returning = false;
        motion?.interrupt();
      }
      el.getAnimations?.().forEach((animation) => animation.cancel());
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    el.style.transition = "";
    if (start.axis === "x") {
      const width = el.clientWidth || window.innerWidth;
      const distance = (dx < 0 ? next : previous) ? dx : dx * .18;
      el.style.transform = "translateX(" + Math.max(-width, Math.min(width, distance)) + "px)";
      return;
    }
    if (motion && start.returning !== false) {
      start.returning = motion.pull(Math.max(0, dy) / (window.innerHeight * .62));
    }
    if (start.returning) {
      el.style.transform = "";
      el.style.opacity = "";
    } else {
      el.style.transform = "translateY(" + dy + "px) scale(" + Math.max(.9, 1 - Math.abs(dy) / 1600) + ")";
      el.style.opacity = String(Math.max(.3, 1 - Math.abs(dy) / 500));
    }
  }

  function end(e: PointerEvent<HTMLDivElement>) {
    // Taking capture from a touched child bubbles its loss to the stage mid-drag.
    if (e.type === "lostpointercapture" && e.target !== e.currentTarget) return;
    pointers.current.delete(e.pointerId);
    const start = drag.current;
    const el = plane.current;
    if (!start || !el) return;
    if (e.type !== "pointerup" || (zoom.current?.state.scale ?? 1) > 1.01) return reset();
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (start.returning && dy < 110) return reset();
    drag.current = null;
    const width = el.clientWidth || window.innerWidth;
    if (gallery && start.axis === "x" && Math.abs(dx) >= Math.min(80, width * .22) && (dx < 0 ? next : previous)) {
      const step = dx < 0 ? 1 : -1;
      nextFrame.current = step * Math.max(0, width - Math.abs(dx));
      gallery.select(gallery.index + step);
    } else if (start.axis === "y" && Math.abs(dy) >= 110) {
      if (start.returning && motion) return motion.dismiss();
      el.style.transition = reduced() ? "" : "transform .18s ease, opacity .18s ease";
      el.style.transform = "translateY(" + Math.sign(dy) * window.innerHeight + "px)";
      el.style.opacity = "0";
      dismiss.current = window.setTimeout(close, reduced() ? 0 : 180);
    } else reset();
  }

  return <div className="viewer-stage" onPointerDown={down} onPointerMove={move} onPointerUp={end}
    onPointerCancel={end} onLostPointerCapture={end}>
    <div className="viewer-plane" ref={plane}>
      {touch && gallery && previous && <div className="viewer-neighbor before"><MediaPreview entry={gallery.entries[gallery.index - 1]} /></div>}
      {children}
      {touch && gallery && next && <div className="viewer-neighbor after"><MediaPreview entry={gallery.entries[gallery.index + 1]} /></div>}
    </div>
    {!touch && gallery && <>
      <button className="viewer-arrow before" aria-label={t("previous")} disabled={!previous}
        onClick={() => gallery.select(gallery.index - 1)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
      </button>
      <button className="viewer-arrow after" aria-label={t("next")} disabled={!next}
        onClick={() => gallery.select(gallery.index + 1)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
    </>}
  </div>;
}
