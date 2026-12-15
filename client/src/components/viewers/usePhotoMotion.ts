import { useContext, useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { PhotoSources } from "./mediaContext";

const DURATION = 500;

function visibleRect(image: HTMLImageElement) {
  if (!image.isConnected || !image.complete || !image.naturalWidth || !image.naturalHeight) return;
  const rect = image.getBoundingClientRect();
  const scroll = image.closest(".messages-scroll, .shared-scroll")?.getBoundingClientRect();
  if (!rect.width || !rect.height ||
      rect.bottom <= Math.max(0, scroll?.top ?? 0) || rect.top >= Math.min(innerHeight, scroll?.bottom ?? innerHeight) ||
      rect.right <= Math.max(0, scroll?.left ?? 0) || rect.left >= Math.min(innerWidth, scroll?.right ?? innerWidth)) return;
  return rect;
}

// Measure only the endpoints. A drag reuses the same geometry on every move.
function transition(root: HTMLElement, layer: HTMLImageElement, thumb: HTMLImageElement, full: HTMLImageElement | null) {
  const flight = layer.parentElement;
  if (!flight?.animate) return;
  const from = visibleRect(thumb);
  const stage = root.querySelector(".viewer-stage")?.getBoundingClientRect();
  if (!from || !stage?.width || !stage.height) return;
  const loaded = full?.complete && full.naturalWidth ? full : null;
  const bounds = loaded?.getBoundingClientRect();
  const target = bounds?.width && bounds.height ? bounds : undefined;
  const fit = Math.min(stage.width / thumb.naturalWidth, stage.height / thumb.naturalHeight);
  const w = target?.width || thumb.naturalWidth * fit;
  const h = target?.height || thumb.naturalHeight * fit;
  const left = target?.left ?? stage.left + (stage.width - w) / 2;
  const top = target?.top ?? stage.top + (stage.height - h) / 2;
  const dx = from.left + from.width / 2 - left - w / 2;
  const dy = from.top + from.height / 2 - top - h / 2;
  // Scale a fixed overflow frame. Counter-scale the image inside cropped tiles
  // so it keeps its aspect ratio without repainting a clip-path on every frame.
  const sx = from.width / w;
  const sy = from.height / h;
  const cropped = Math.abs(sx - sy) > .005;
  const controls = root.querySelectorAll<HTMLElement>(".file-viewer-header, .viewer-strip, .viewer-arrow");
  // The touch viewer has an independent backdrop, so an uncropped photo
  // can move directly without rasterizing a second full-size image.
  const shade = root.querySelector<HTMLElement>(".viewer-photo-shade");
  // During a horizontal swipe the parent can still be translating.
  const sliding = shade && loaded?.closest(".viewer-plane")?.getAnimations?.().length;
  const direct = loaded && target && !cropped && !sliding && shade ? { frame: loaded, backdrop: shade } : undefined;
  const frame = direct?.frame ?? flight;
  const backdrop = direct?.backdrop ?? root;
  if (!direct) {
    const image = loaded ?? thumb;
    layer.crossOrigin = image.crossOrigin;
    layer.src = image.currentSrc || image.src;
    Object.assign(frame.style, { left: left + "px", top: top + "px", width: w + "px", height: h + "px" });
  }
  thumb.dataset.photoOrigin = "";
  root.dataset.photoMoving = direct ? "image" : "frame";

  function frameAt(open: number) {
    const k = 1 - open;
    return `translate3d(${dx * k}px,${dy * k}px,0) scale(${open + sx * k},${open + sy * k})`;
  }
  function imageAt(open: number) {
    const x = open + sx * (1 - open);
    const y = open + sy * (1 - open);
    const cover = Math.max(x, y);
    return `scale(${cover / x},${cover / y})`;
  }
  const controlsAt = (open: number) => Math.max(0, (open - .57) / .43);
  let position = 1;
  let pullStart: number | undefined;
  let running: Animation[] = [];
  let destination = 1;

  function cancel() {
    for (const animation of running) {
      animation.onfinish = null;
      animation.cancel();
    }
    running = [];
  }

  function interrupt() {
    if (!running.length) return;
    const progress = running[0].effect?.getComputedTiming().progress ?? 0;
    position += (destination - position) * progress;
    cancel();
  }

  return {
    fromThumbnail() { position = 0; },
    pull(progress: number) {
      interrupt();
      pullStart ??= position;
      position = pullStart * (1 - Math.min(1, progress));
      frame.style.transform = frameAt(position);
      if (cropped) layer.style.transform = imageAt(position);
      backdrop.style.opacity = String(position);
      controls.forEach((el) => { el.style.opacity = String(controlsAt(position)); });
    },
    run(to: 0 | 1, done: () => void) {
      interrupt();
      pullStart = undefined;
      destination = to;
      const timing: KeyframeAnimationOptions = {
        duration: Math.max(90, DURATION * Math.abs(position - to)),
        easing: "cubic-bezier(.333333, 0, .666667, 1)",
        fill: "both",
      };
      const move = frame.animate({ transform: [frameAt(position), frameAt(to)] }, timing);
      running.push(move, backdrop.animate({ opacity: [position, to] }, timing));
      if (cropped) {
        // The inverse scale is nonlinear. Sample it once, before playback.
        const transform = Array.from({ length: 25 }, (_, i) => imageAt(position + (to - position) * i / 24));
        running.push(layer.animate({ transform }, timing));
      }
      const fade = [{ opacity: controlsAt(position), offset: 0 }];
      if ((position - .57) * (to - .57) < 0) fade.push({ opacity: 0, offset: (.57 - position) / (to - position) });
      fade.push({ opacity: controlsAt(to), offset: 1 });
      controls.forEach((el) => running.push(el.animate(fade, timing)));
      move.onfinish = done;
    },
    dispose() {
      cancel();
      if (!direct) layer.removeAttribute("src");
      delete thumb.dataset.photoOrigin;
      delete root.dataset.photoMoving;
      frame.style.transform = "";
      layer.style.transform = "";
      backdrop.style.opacity = "";
      controls.forEach((el) => { el.style.opacity = ""; });
    },
  };
}

export function usePhotoMotion(id: string | undefined, root: RefObject<HTMLDivElement | null>,
  image: RefObject<HTMLImageElement | null>, zoom: RefObject<{ state: { scale: number } } | null>, close: () => void, failed: boolean) {
  const sources = useContext(PhotoSources);
  const layer = useRef<HTMLImageElement>(null);
  const current = useRef<ReturnType<typeof transition>>(undefined);
  const closing = useRef(false);
  const waiting = useRef(false);

  function clear() {
    current.current?.dispose();
    current.current = undefined;
    closing.current = false;
    waiting.current = false;
  }
  function reveal() {
    // Keep the expanded thumbnail while a slow original is downloaded or decrypted.
    if (image.current?.complete && image.current.naturalWidth) clear();
    else waiting.current = true;
  }
  function start() {
    if (failed) return;
    if (current.current) return current.current;
    const thumb = id && sources?.get(id);
    if (!thumb || !root.current || !layer.current || (zoom.current?.state.scale ?? 1) > 1.01 ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    current.current = transition(root.current, layer.current, thumb, image.current);
    return current.current;
  }

  // Opening belongs to the gallery visit. Selecting another item must not replay it.
  const enter = useEffectEvent(() => {
    const motion = start();
    if (!motion) return;
    motion.fromThumbnail();
    motion.run(1, reveal);
  });
  useLayoutEffect(() => { enter(); }, []);
  const settle = useEffectEvent(() => {
    const dismissing = closing.current;
    clear();
    if (dismissing) close();
  });
  useLayoutEffect(() => {
    if (!id) return;
    const resize = () => settle();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      clear();
    };
  }, [id]);
  // Changing the selection clears the old intent first. A failure of the same
  // image, like a resize, must still complete an already requested dismissal.
  useLayoutEffect(() => {
    if (failed) settle();
  }, [failed]);

  function dismiss() {
    if (closing.current) return;
    waiting.current = false;
    const motion = start();
    if (!motion) return close();
    closing.current = true;
    motion.run(0, () => { clear(); close(); });
  }

  return {
    layer, dismiss,
    loaded: () => { if (waiting.current) clear(); },
    closing: () => closing.current,
    interrupt: () => { if (!closing.current) clear(); },
    pull(progress: number) {
      const motion = start();
      if (!motion || closing.current) return false;
      waiting.current = false;
      motion.pull(progress);
      return true;
    },
    restore() {
      if (!closing.current) current.current?.run(1, reveal);
    },
  };
}
