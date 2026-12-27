import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResizeObserverStub } from "../test/resizeObserverStub";
import { useNativeOverlayLayout } from "./useNativeOverlayLayout";

afterEach(() => {
  vi.unstubAllGlobals();
  ResizeObserverStub.reset();
});

it("clips scrolled media to the stage without resizing the native video or clipping cinema", () => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  let frame!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const stage = document.createElement("div");
  stage.className = "share-camera-stage";
  stage.dataset.split = "horizontal";
  stage.getBoundingClientRect = () => new DOMRect(10, 20, 320, 410);
  const clipEl = document.createElement("div");
  stage.append(clipEl);
  clipEl.getBoundingClientRect = () => new DOMRect(-50, 30, 520, 600);
  const boxes = [{ key: "peer", el: clipEl }];
  const publish = vi.fn();
  const { unmount } = renderHook(() => useNativeOverlayLayout({ active: true, clipEl, boxes, publish, hide: vi.fn() }));
  frame(1000);
  const full = { x: -50, y: 30, width: 520, height: 600 };
  expect(publish.mock.lastCall?.[0]).toMatchObject({
    clip: { x: 10, y: 30, width: 320, height: 400 }, rects: { peer: full },
  });
  clipEl.classList.add("cinema");
  frame(1300);
  expect(publish.mock.lastCall?.[0].clip).toEqual(full);
  unmount();
});

it("restores the same two native boxes after keyboard and visibility changes and releases them on exit", () => {
  const viewport = new EventTarget();
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  let frame!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const clipEl = document.createElement("div");
  clipEl.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600);
  const boxes = ["peer", "self"].map((key, i) => {
    const el = document.createElement("button");
    clipEl.append(el);
    el.getBoundingClientRect = () => new DOMRect(0, 0, i ? 90 : 300, i ? 180 : 600);
    return { key, el };
  });
  const publish = vi.fn();
  const hide = vi.fn();
  const { unmount } = renderHook(() => useNativeOverlayLayout({ active: true, clipEl, boxes, publish, hide }));
  frame(1000);
  frame(1300);
  expect(publish).toHaveBeenCalledOnce();
  viewport.dispatchEvent(new Event("scroll"));
  frame(1320);
  viewport.dispatchEvent(new Event("scroll"));
  frame(1340);
  expect(publish).toHaveBeenCalledOnce();
  viewport.dispatchEvent(new Event("resize"));
  frame(1400);
  document.dispatchEvent(new Event("visibilitychange"));
  frame(1500);
  expect(publish).toHaveBeenCalledTimes(3);
  expect(publish.mock.calls[2][0].rects).toEqual(publish.mock.calls[0][0].rects);
  unmount();
  expect(hide).toHaveBeenCalledOnce();
});

// The camera flip button on the user's own video. The slower hit tests run ten times a second; a hole
// found by them trailed behind a video being dragged.
describe("a round control on a video", () => {
  let frame!: FrameRequestCallback;
  let box = new DOMRect(0, 0, 300, 600);
  let offset = { x: 0, y: 0 };
  let over: Element | null = null;
  const publish = vi.fn();
  const el = document.createElement("button");
  const control = document.createElement("button");
  const clipEl = document.createElement("div");
  const lastHoles = () => publish.mock.lastCall?.[0].holes;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    publish.mockReset();
    offset = { x: 0, y: 0 };
    over = null;
    box = new DOMRect(0, 0, 300, 600);
    control.className = "over-video";
    control.innerHTML = "<svg></svg>";
    clipEl.replaceChildren(el, control);
    document.body.replaceChildren(clipEl);
    clipEl.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
    el.getBoundingClientRect = () => new DOMRect(box.x + offset.x, box.y + offset.y, box.width, box.height);
    control.getBoundingClientRect = () => new DOMRect(8 + offset.x, 556 + offset.y, 36, 36);
    // jsdom has no layout: what lies on top is told here, the control itself unless covered.
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: (x: number, y: number) => {
      const r = control.getBoundingClientRect();
      const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      return over ?? (inside ? control.firstElementChild : el);
    } });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    document.body.replaceChildren();
  });

  function follow() {
    const boxes = [{ key: "me", el }];
    return renderHook(() => useNativeOverlayLayout({ active: true, clipEl, boxes, publish, hide: vi.fn() }));
  }

  it("should be cut out round", () => {
    const { unmount } = follow();
    frame(1000);
    expect(lastHoles()).toEqual([{ x: 8, y: 556, width: 36, height: 36, radius: 18 }]);
    unmount();
  });

  it("should move in the same layout as its video, on every frame of a drag", () => {
    const { unmount } = follow();
    frame(1000);
    for (const [i, x] of [10, 20, 30].entries()) {
      offset = { x, y: 0 };
      frame(1016 + i * 16);
      expect(publish.mock.lastCall?.[0]).toMatchObject({ rects: { me: { x } }, holes: [{ x: 8 + x, radius: 18 }] });
    }
    unmount();
  });

  it("should not be cut through whatever covers it", () => {
    const { unmount } = follow();
    over = document.createElement("button"); // the other person's small video, dragged over it
    frame(1000);
    expect(lastHoles()).toEqual([]);
    unmount();
  });
});
