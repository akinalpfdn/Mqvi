import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
