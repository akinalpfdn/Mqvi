import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ResizeObserverStub } from "../test/resizeObserverStub";
import { useNativeOverlayLayout } from "./useNativeOverlayLayout";

afterEach(() => {
  vi.unstubAllGlobals();
  ResizeObserverStub.reset();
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
