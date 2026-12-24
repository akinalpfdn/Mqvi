import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { desktopStory } from "./desktopStory";
import { useAutoplay } from "./useAutoplay";

const WINDOW = 800;
const ROOM = 7000;
let top = 0;
const section = document.createElement("section");
const ref = { current: section };
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const emit = (name: string, extra: object = {}) => window.dispatchEvent(Object.assign(new Event(name), extra));
/** The visitor's own scroll. */
function scrollBy(px: number) {
  top += px;
  emit("scroll");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout", "Date"] });
  top = 0;
  window.innerHeight = WINDOW;
  Object.defineProperty(section, "offsetHeight", { configurable: true, value: ROOM + WINDOW });
  section.getBoundingClientRect = () => ({ top: -top }) as DOMRect;
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => top);
  // A real page rounds the position and tells about it.
  vi.stubGlobal("scrollTo", (options: ScrollToOptions) => {
    top = Math.round(options.top!);
    emit("scroll");
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("useAutoplay", () => {
  it("should start by itself when nobody touched the page for four seconds", () => {
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(3900);
    expect(top).toBe(0);
    wait(2000);
    expect(top).toBeGreaterThan(0);
  });

  it("should play to the end of the story and stay there", () => {
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(300_000);
    expect(top).toBe(ROOM);
    scrollBy(400);
    wait(60_000);
    expect(top).toBe(ROOM + 400);
  });

  it.each(["wheel", "pointerdown", "keydown"])("should stop at once on a %s and go on after a while", (name) => {
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(9000);
    emit(name);
    const stopped = top;
    wait(7000);
    expect(top).toBe(stopped);
    wait(3000);
    expect(top).toBeGreaterThan(stopped);
  });

  it("should go on from where the visitor scrolled back to", () => {
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(30_000);
    scrollBy(-500);
    const back = top;
    wait(7000);
    expect(top).toBe(back);
    wait(3000);
    expect(top).toBeGreaterThan(back);
    expect(top).toBeLessThan(back + 500);
  });

  it("should not move under a finger that rests on the page", () => {
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(9000);
    emit("touchstart", { touches: [{}] });
    const held = top;
    wait(60_000);
    expect(top).toBe(held);
    emit("touchend", { touches: [] });
    wait(10_000);
    expect(top).toBeGreaterThan(held);
  });

  it("should wait while a window is open over the page", () => {
    const guide = document.createElement("div");
    guide.setAttribute("aria-modal", "true");
    document.body.append(guide);
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(60_000);
    expect(top).toBe(0);
    guide.remove();
    wait(10_000);
    expect(top).toBeGreaterThan(0);
  });

  it("should wait while the tab is in the background", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(60_000);
    expect(top).toBe(0);
    hidden.mockReturnValue(false);
    wait(6000);
    expect(top).toBeGreaterThan(0);
  });

  it("should play when motion is reduced too", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    renderHook(() => useAutoplay(ref, desktopStory));
    wait(6000);
    expect(top).toBeGreaterThan(0);
  });

  it("should leave the page alone once it is gone", () => {
    const { unmount } = renderHook(() => useAutoplay(ref, desktopStory));
    unmount();
    wait(60_000);
    expect(top).toBe(0);
  });
});
