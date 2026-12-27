/**
 * Keeps native views drawn over the web view on the page's boxes, with holes where the page draws
 * over them. The page owns the layout; native only follows. Used by the call screen's video and by
 * watched screen shares in native voice.
 */

import { useEffect, useRef } from "react";

/** Keeps the samples off the box's own border, where the hit test can land on a neighbour. */
const SAMPLE_INSET = 2;
/** Hit-testing for overlays runs at most this often, even while boxes are tracked every frame. */
const OCCLUSION_INTERVAL_MS = 100;
/** After a change or user input, measure every frame for this long. */
const BUSY_MS = 500;
/** Otherwise measure this often: the page still moves or gets covered without input. */
const IDLE_INTERVAL_MS = 250;
/** Input that is about to move a box or open something over it. */
const WAKE_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "scroll", "resize", "orientationchange", "load"];

export type Rect = { x: number; y: number; width: number; height: number } | null;
/** What native cuts out of the video: a rectangle, or with a radius the round control in it. */
export type Hole = NonNullable<Rect> & { radius?: number };
/**
 * A round control that stands on a video and moves with it. It is measured with the video, every frame:
 * found by the slower hit tests, its hole would trail behind a dragged one.
 */
const CONTROL_CLASS = "over-video";

function rectOf(element: HTMLElement | null): Rect {
  if (!element) return null;
  const box = element.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return null;
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

// Native views do not inherit the page's scroll clipping. Intersect only the
// mask, leaving the video bounds intact. A fixed cinema panel escapes the stage.
function visibleClip(element: HTMLElement | null): Rect {
  if (!element) return null;
  const clip = rectOf(element);
  if (!clip || element.classList.contains("cinema")) return clip;
  const stage = element.closest<HTMLElement>(".share-camera-stage[data-split]");
  if (!stage) return clip;
  const bounds = stage.getBoundingClientRect();
  const x = Math.max(clip.x, bounds.left);
  const y = Math.max(clip.y, bounds.top);
  const width = Math.min(clip.x + clip.width, bounds.right) - x;
  const height = Math.min(clip.y + clip.height, bounds.bottom) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function same(a: Rect, b: Rect): boolean {
  if (a === null || b === null) return a === b;
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * Occlusion sampling: a point every SAMPLE_STEP, spread thinner on a big feed so the work per
 * pass stays bounded. A fixed 5x5 grid sampled a phone-sized feed every 75-200px, and anything
 * smaller than that fell between the points and was drawn over by the native layer.
 */
const SAMPLE_STEP = 24;
const SAMPLE_BUDGET = 300;

/** The overlay a hit belongs to: its top-most box short of the video, skipping pass-through layers. */
function overlayRoot(hit: Element, boxes: readonly (HTMLElement | null)[]): Element {
  const chain: Element[] = [];
  for (let el: Element | null = hit; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (boxes.some((box) => box !== null && el.contains(box))) break;
    chain.push(el);
    // A fixed overlay can escape an off-video ancestor; that ancestor is not its visible box.
    if (getComputedStyle(el).position === "fixed") break;
  }
  // A pointer-events:none layer (a toast container, say) spans far more than what it shows.
  for (let i = chain.length - 1; i >= 0; i--) {
    if (getComputedStyle(chain[i]).pointerEvents !== "none") return chain[i];
  }
  return hit;
}

function overlaps(a: NonNullable<Rect>, b: NonNullable<Rect>): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function sampleGrid(width: number, height: number): { columns: number; rows: number } {
  const wanted = (width * height) / (SAMPLE_STEP * SAMPLE_STEP);
  const step = SAMPLE_STEP * Math.max(1, Math.sqrt(wanted / SAMPLE_BUDGET));
  return {
    columns: Math.max(2, Math.ceil(width / step) + 1),
    rows: Math.max(2, Math.ceil(height / step) + 1),
  };
}

function union(a: NonNullable<Rect>, b: NonNullable<Rect>): NonNullable<Rect> {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/**
 * What the page draws over the video boxes, as rectangles for the native layer to cut out.
 * Overlapping ones are merged: the native mask cuts with even-odd filling.
 */
export function coverings(
  rects: readonly Rect[],
  clip: Rect,
  boxes: readonly (HTMLElement | null)[],
): NonNullable<Rect>[] {
  if (!clip) return [];
  const found = new Set<Element>();
  for (const rect of rects) {
    if (!rect) continue;
    // Only the part inside the call area is drawn, so only that part is sampled.
    const left = Math.max(rect.x, clip.x) + SAMPLE_INSET;
    const top = Math.max(rect.y, clip.y) + SAMPLE_INSET;
    const right = Math.min(rect.x + rect.width, clip.x + clip.width) - SAMPLE_INSET;
    const bottom = Math.min(rect.y + rect.height, clip.y + clip.height) - SAMPLE_INSET;
    if (right <= left || bottom <= top) continue;
    const { columns, rows } = sampleGrid(right - left, bottom - top);
    for (let i = 0; i < columns; i++) {
      for (let j = 0; j < rows; j++) {
        const x = columns === 1 ? left : left + ((right - left) * i) / (columns - 1);
        const y = rows === 1 ? top : top + ((bottom - top) * j) / (rows - 1);
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest(`.${CONTROL_CLASS}`)) continue;
        if (boxes.some((box) => box !== null && (box === hit || box.contains(hit)))) continue;
        // A box's ancestor (its panel) is drawn under the box, never over it: cutting it out
        // removed the whole video (measured on Android, 2026-12-08).
        if (boxes.some((box) => box !== null && hit.contains(box))) continue;
        found.add(overlayRoot(hit, boxes));
      }
    }
  }

  const holes: NonNullable<Rect>[] = [];
  for (const el of found) {
    const r = el.getBoundingClientRect();
    if (r.width >= 1 && r.height >= 1) holes.push({ x: r.left, y: r.top, width: r.width, height: r.height });
  }
  // Merge until no two overlap: a merged hole can reach one it did not touch before.
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < holes.length && !merged; i++) {
      for (let j = i + 1; j < holes.length; j++) {
        if (!overlaps(holes[i], holes[j])) continue;
        holes[i] = union(holes[i], holes[j]);
        holes.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  return holes;
}

function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  return a.length === b.length && a.every((hole, i) => same(hole, b[i]));
}

// Even-odd native masks fill overlapping holes back in. Subtract existing
// holes instead of merging a thin border and a label into a large blank box.
function subtractHole(r: NonNullable<Rect>, cut: NonNullable<Rect>): NonNullable<Rect>[] {
  if (!overlaps(r, cut)) return [r];
  const top = Math.max(r.y, cut.y);
  const bottom = Math.min(r.y + r.height, cut.y + cut.height);
  const right = cut.x + cut.width;
  return [
    { ...r, height: top - r.y },
    { ...r, y: bottom, height: r.y + r.height - bottom },
    { x: r.x, y: top, width: cut.x - r.x, height: bottom - top },
    { x: right, y: top, width: r.x + r.width - right, height: bottom - top },
  ].filter((piece) => piece.width > 0 && piece.height > 0);
}

// The label and outline must pass pointer events through to the drop target.
// Track them directly at frame speed, independently of the slower hit tests.
function withDragFeedback(base: Hole[], clip: Rect, rects: Rect[], label: HTMLElement | undefined): Hole[] {
  if (!label || !clip) return base;
  const holes = [...base];
  const add = (r: NonNullable<Rect>) => {
    if (!overlaps(clip, r) || !rects.some((box) => box && overlaps(box, r))) return;
    let parts = [r];
    for (const hole of holes) parts = parts.flatMap((part) => subtractHole(part, hole));
    holes.push(...parts);
  };
  const tag = rectOf(label);
  if (tag) add(tag);
  const outline = document.querySelector<HTMLElement>("[data-media-drop] > .media-drop-outline");
  if (!outline) return holes;
  const { left, top, right, bottom, width, height } = outline.getBoundingClientRect();
  const edge = Math.min(parseFloat(getComputedStyle(outline).borderTopWidth), width / 2, height / 2);
  if (edge > 0) {
    add({ x: left, y: top, width, height: edge });
    add({ x: left, y: bottom - edge, width, height: edge });
    add({ x: left, y: top, width: edge, height });
    add({ x: right - edge, y: top, width: edge, height });
  }
  return holes;
}

/** The controls that can be seen: one under another video or a sheet must not be cut through to. */
function withControls(base: Hole[], clip: Rect, rects: Rect[], controls: HTMLCollectionOf<Element>): Hole[] {
  if (!clip || !controls.length) return base;
  const holes = [...base];
  for (const control of controls) {
    const r = control instanceof HTMLElement ? rectOf(control) : null;
    if (!r || !overlaps(clip, r) || !rects.some((box) => box && overlaps(box, r))) continue;
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!top || !control.contains(top)) continue;
    const covering = holes.filter((hole) => overlaps(hole, r));
    if (covering.length === 0) holes.push({ ...r, radius: Math.min(r.width, r.height) / 2 });
    else {
      let parts = [r];
      for (const hole of covering) parts = parts.flatMap((part) => subtractHole(part, hole));
      holes.push(...parts);
    }
  }
  return holes;
}

/** Geometry filter before a grid of hit tests. Ignore the feeds and their ancestors;
 * other elements may cover them, including portals and children of pass-through containers.
 * Only evaluated after invalidation, never on every idle tick.
 */
function overlayCandidates(
  rects: readonly Rect[], clip: Rect, boxes: readonly (HTMLElement | null)[], escaped: ReadonlySet<Element>,
): Element[] {
  if (!clip || !rects.some(Boolean)) return [];
  const candidates: Element[] = [];
  const visited = new Set<Element>();
  const visit = (element: Element) => {
    if (visited.has(element) || element.classList.contains(CONTROL_CLASS) || boxes.some((box) => box?.contains(element))) return;
    visited.add(element);
    const style = getComputedStyle(element);
    if (style.display === "none") return;
    const r = element.getBoundingClientRect();
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const intersects = r.width >= 1 && r.height >= 1 && overlaps(rect, clip);
    if (intersects && rects.some((feed) => feed && overlaps(rect, feed)) &&
        !boxes.some((box) => box && element.contains(box)) &&
        style.visibility !== "hidden" && style.pointerEvents !== "none") candidates.push(element);
    // Scrollers outside the clip can contain thousands of messages. Positioned descendants
    // that escape clipping are visited independently; portals remain separate body roots.
    const clips = (value: string) => /^(hidden|clip|auto|scroll)$/.test(value);
    if (!intersects && clips(style.overflowX || style.overflow) && clips(style.overflowY || style.overflow)) return;
    for (const child of element.children) visit(child);
  };
  for (const root of document.body.children) visit(root);
  for (const element of escaped) if (element.isConnected) visit(element);
  return candidates;
}


/** A box the native side draws into, keyed so native can tell its views apart. */
export type OverlayBox = { key: string; el: HTMLElement | null };

export type OverlayLayout = {
  clip: Rect;
  /** Every box, by key; null when it has no size on screen. */
  rects: Record<string, Rect>;
  holes: Hole[];
};

/**
 * `boxes` and `publish` must keep their identity between renders unless they change: a new one
 * restarts the measuring and republishes the layout. `hide` runs when the boxes go away.
 */
export function useNativeOverlayLayout(options: {
  active: boolean;
  /** The area the boxes are confined to — the box the page clips them against. */
  clipEl: HTMLElement | null;
  boxes: readonly OverlayBox[];
  publish: (layout: OverlayLayout) => void;
  hide: () => void;
}): void {
  const { clipEl, boxes, publish } = options;
  // No boxes means no observers or layout work (a native call can be audio only).
  const active = options.active && boxes.some((box) => box.el !== null);

  const hideRef = useRef(options.hide);
  useEffect(() => {
    hideRef.current = options.hide;
  });

  // Hidden only when the boxes go away. A new box, clip or publisher is just the next layout:
  // hiding for it blanked the views for a frame on every change.
  useEffect(() => {
    if (!active) {
      hideRef.current();
      return;
    }
    return () => hideRef.current();
  }, [active]);

  useEffect(() => {
    if (!active) return;

    const elements = boxes.map((box) => box.el);
    let lastClip: Rect = null;
    let lastRects: Rect[] = elements.map(() => null);
    let first = true;
    let frame = 0;
    let busyUntil = 0;
    let lastRun = 0;
    let lastOcclusion = -Infinity;
    let occlusionDirty = true;
    const moving = new Map<Element, Set<string>>();
    const observedOverlays = new Set<Element>();
    // Index out-of-flow descendants once, then only changed subtrees. They can escape an
    // off-video scroller; measuring that whole scroller on every scroll would defeat pruning.
    const escaped = new Set<Element>();
    const indexPositioned = (root: Element) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let element: Element | null = root;
      while (element) {
        const position = getComputedStyle(element).position;
        if (position === "fixed" || position === "absolute") escaped.add(element);
        else escaped.delete(element);
        element = walker.nextNode() as Element | null;
      }
    };
    indexPositioned(document.body);
    let wasMovingOverVideo = false;
    const dragLabels = document.getElementsByClassName("media-drag-label");
    let staticHoles: NonNullable<Rect>[] = [];
    let lastHoles: Hole[] = [];
    const controls = document.getElementsByClassName(CONTROL_CLASS);

    const publishIfChanged = (now: number) => {
      const clip = visibleClip(clipEl);
      const rects = elements.map(rectOf);
      const layoutChanged = !same(clip, lastClip) || !sameRects(rects, lastRects);
      const movingOverVideo = [...moving.keys()].some((element) => {
        const r = element.getBoundingClientRect();
        const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
        return clip && overlaps(rect, clip) && rects.some((box) => box && overlaps(rect, box));
      });
      occlusionDirty ||= layoutChanged || movingOverVideo || wasMovingOverVideo;
      wasMovingOverVideo = movingOverVideo;
      if (occlusionDirty && now - lastOcclusion >= OCCLUSION_INTERVAL_MS) {
        lastOcclusion = now;
        occlusionDirty = false;
        const candidates = new Set(overlayCandidates(rects, clip, elements, escaped));
        for (const element of observedOverlays) {
          if (!candidates.has(element)) { resize.unobserve(element); observedOverlays.delete(element); }
        }
        for (const element of candidates) {
          if (!observedOverlays.has(element)) { resize.observe(element); observedOverlays.add(element); }
        }
        staticHoles = candidates.size ? coverings(rects, clip, elements) : [];
      }
      const label = dragLabels[0];
      const holes = withDragFeedback(withControls(staticHoles, clip, rects, controls), clip, rects,
        label instanceof HTMLElement ? label : undefined);
      if (!first && !layoutChanged && sameRects(holes, lastHoles)) return;
      first = false;
      lastHoles = holes;
      busyUntil = now + BUSY_MS;
      lastClip = clip;
      lastRects = rects;
      const byKey: Record<string, Rect> = {};
      boxes.forEach((box, i) => {
        byKey[box.key] = rects[i];
      });
      publish({ clip, rects: byKey, holes });
    };

    // Rects move and get covered without events, so this polls: every frame while something is
    // happening, a few times a second otherwise — a long call would keep the thread busy for nothing.
    const tick = (now: number) => {
      if (first || now < busyUntil || now - lastRun >= IDLE_INTERVAL_MS) {
        lastRun = now;
        publishIfChanged(now);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    const wake = () => {
      busyUntil = performance.now() + BUSY_MS;
      occlusionDirty = true;
    };
    // Returning from chat or dismissing the iOS keyboard can restore exactly
    // the old DOM bounds while the native renderer or its mask is still hidden.
    const restore = () => {
      first = true;
      lastOcclusion = -Infinity;
      wake();
    };
    // Text clocks and video-internal updates do not invalidate unrelated overlays. Structural
    // changes and CSS attributes can expose a portal without any user input.
    const mutations = new MutationObserver((records) => {
      for (const element of moving.keys()) if (!element.isConnected) moving.delete(element);
      for (const element of escaped) if (!element.isConnected) escaped.delete(element);
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof Element) indexPositioned(record.target);
        for (const node of record.addedNodes) if (node instanceof Element) indexPositioned(node);
      }
      if (records.some((record) => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (!target || elements.some((box) => box?.contains(target))) return false;
        if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element)) return true;
        if (record.type === "attributes") return true;
        const r = target.getBoundingClientRect();
        return lastClip !== null && overlaps({ x: r.left, y: r.top, width: r.width, height: r.height }, lastClip);
      })) wake();
    });
    mutations.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "open"],
    });
    const resize = new ResizeObserver(wake);
    resize.observe(document.body);
    for (const element of [clipEl, ...elements]) if (element) resize.observe(element);

    // CSS motion changes neither DOM attributes nor ResizeObserver dimensions (transforms).
    const motion = (event: Event) => {
      const element = event.target;
      if (!(element instanceof Element) || elements.some((box) => box?.contains(element))) return;
      const key = "animationName" in event ? `a:${event.animationName}` : "propertyName" in event ? `t:${event.propertyName}` : event.type;
      if (event.type === "animationstart" || event.type === "transitionrun") {
        const names = moving.get(element) ?? new Set<string>();
        names.add(key);
        moving.set(element, names);
      } else {
        moving.get(element)?.delete(key);
        if (moving.get(element)?.size === 0) moving.delete(element);
      }
      wake();
    };
    const motionEvents = ["animationstart", "animationend", "animationcancel", "transitionrun", "transitionend", "transitioncancel"];
    for (const type of motionEvents) window.addEventListener(type, motion, true);
    for (const type of WAKE_EVENTS) window.addEventListener(type, wake, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", restore);
    window.visualViewport?.addEventListener("scroll", wake);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", restore);

    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      for (const type of motionEvents) window.removeEventListener(type, motion, true);
      for (const type of WAKE_EVENTS) window.removeEventListener(type, wake, { capture: true });
      window.visualViewport?.removeEventListener("resize", restore);
      window.visualViewport?.removeEventListener("scroll", wake);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", restore);
    };
  }, [active, clipEl, boxes, publish]);
}
