import { flushSync } from "react-dom";
import { liftMedia } from "./mediaDragMotion";
import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { calculateZone, type DropZone } from "../layout/dropZone";

export type MediaDrop = (from: HTMLElement, to: HTMLElement, zone: DropZone) => void;
const tile = "[data-camera-id], [data-share-id]";
const controls = "button:not(.voice-camera-button), select, input, .camera-options, .cinema, [data-preview]";

/** A center drop swaps the slots. At an edge the dragged item takes that side. */
export function placeMedia(zone: DropZone, sourceFirst: boolean, reversed = false) {
  if (zone === "center") return { reversed: !reversed };
  const direction = zone === "left" || zone === "right" ? "horizontal" : "vertical";
  return { direction, reversed: sourceFirst !== (zone === "left" || zone === "top") } as const;
}

/** Use the chat panel drop zones. Never lift a video out of its LiveKit or native layout. */
export function useMediaDrag(key: string | undefined, mode: "pair" | "grid" | "mixed", drop: MediaDrop, cameraDrop?: MediaDrop) {
  const cleanup = useRef<(() => void) | null>(null);
  const landing = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useLayoutEffect(() => () => {
    cleanup.current?.();
    landing.current?.();
    landing.current = null;
  }, [key, mode]);

  function begin(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.isPrimary === false || cleanup.current || document.fullscreenElement) return;
    const hit = event.target;
    const root = event.currentTarget;
    if (!(hit instanceof Element) || hit.closest(controls)) return;
    const source = hit.closest<HTMLElement>(tile);
    if (!source || !root.contains(source)) return;
    landing.current?.();
    landing.current = null;
    event.stopPropagation();
    const { pointerId, clientX, clientY } = event;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let frame = 0;
    let latest: PointerEvent;
    let highlight: HTMLElement | undefined;
    let preview: ReturnType<typeof liftMedia> | undefined;

    const finish = (next?: { target: HTMLElement; zone: DropZone }, animate = true) => {
      controller.abort();
      cleanup.current = null;
      if (root.hasPointerCapture?.(pointerId)) root.releasePointerCapture(pointerId);
      cancelAnimationFrame(frame);
      if (highlight) delete highlight.dataset.mediaDrop;
      delete root.dataset.mediaDragging;
      delete source.dataset.mediaSource;
      if (!preview) return;
      if (!animate) return preview.dispose();
      if (next) {
        const apply = cameraDrop && next.target.dataset.cameraId ? cameraDrop : drop;
        flushSync(() => apply(source, next.target, next.zone));
      }
      landing.current = preview.land(!!next) ?? null;
    };
    const cancel = () => finish();
    cleanup.current = () => finish(undefined, false);

    const targetAt = (e: PointerEvent) => {
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (!hit || hit.closest(controls)) return;
      const target = hit.closest<HTMLElement>(tile);
      if (!target || target === source) return;
      // The inner share split owns its own gestures until a camera joins the layout.
      const cross = cameraDrop && target.dataset.cameraId && root.closest(".share-camera-stage")?.contains(target);
      if (!root.contains(target) && !cross) return;
      const cameras = source.dataset.cameraId && target.dataset.cameraId;
      if (mode === "grid" && !cross && !!source.dataset.cameraId !== !!target.dataset.cameraId) return;
      const zone = (mode === "grid" && !cross) || (mode === "mixed" && cameras)
        ? "center" : calculateZone(e.clientX, e.clientY, target.getBoundingClientRect());
      return { target, zone } as const;
    };

    // Coalesce high-polling mice. Pointer-up still resolves the exact release position.
    function paint() {
      frame = 0;
      const e = latest;
      const next = targetAt(e);
      preview?.move(e.clientX, e.clientY);
      if (highlight && highlight !== next?.target) delete highlight.dataset.mediaDrop;
      highlight = next?.target;
      if (next && next.target.dataset.mediaDrop !== next.zone) next.target.dataset.mediaDrop = next.zone;
    }

    window.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      if (!root.contains(source)) return cancel();
      if (!dragged.current) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
        dragged.current = true;
        root.setPointerCapture?.(pointerId);
        root.dataset.mediaDragging = "";
        source.dataset.mediaSource = "";
        preview = liftMedia(source, e.clientX, e.clientY);
        latest = e;
        paint();
        return;
      }
      latest = e;
      if (!frame) frame = requestAnimationFrame(paint);
    }, options);
    window.addEventListener("pointerup", (e) => {
      if (e.pointerId !== pointerId) return;
      const next = dragged.current && root.contains(source) ? targetAt(e) : undefined;
      finish(next);
    }, options);
    window.addEventListener("pointercancel", (e) => { if (e.pointerId === pointerId) cancel(); }, options);
    root.addEventListener("lostpointercapture", (e) => {
      if (e.target === root && "pointerId" in e && e.pointerId === pointerId) cancel();
    }, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("resize", cancel, options);
    window.addEventListener("contextmenu", cancel, options);
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !dragged.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }, options);
  }

  function suppressClick(event: MouseEvent) {
    if (!dragged.current || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  }

  return key ? {
    "data-media-drag": mode,
    onPointerDownCapture: () => { if (!cleanup.current) dragged.current = false; },
    onPointerDown: begin,
    onClickCapture: suppressClick,
    onDoubleClickCapture: suppressClick,
  } : {};
}
