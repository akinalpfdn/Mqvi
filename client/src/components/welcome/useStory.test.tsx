import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopStory } from "./desktopStory";
import { OPENING } from "./story";
import { useStory } from "./useStory";

const { frames, rest, end, pictureAt, startOf } = desktopStory;
const WINDOW = 800;
const ROOM = 7000;
let top = 0;
const section = document.createElement("section");
const ref = { current: section };

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** Scrolls to a share of the story and lets the picture catch up. */
function scrollTo(share: number) {
  top = -ROOM * share;
  act(() => { window.dispatchEvent(new Event("scroll")); });
  wait(3000);
}
const indexAt = (share: number) => pictureAt(rest + share * (end - rest)).index;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "Date"] });
  top = 0;
  window.innerHeight = WINDOW;
  Object.defineProperty(section, "offsetHeight", { configurable: true, value: ROOM + WINDOW });
  section.getBoundingClientRect = () => ({ top }) as DOMRect;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useStory", () => {
  it("should let the friend's first line arrive by itself and then wait for the scroll", () => {
    const { result } = renderHook(() => useStory(ref, desktopStory));
    expect(result.current.index).toBe(0);
    wait(4000);
    expect(result.current.index).toBe(OPENING);
    wait(60_000);
    expect(result.current.index).toBe(OPENING);
  });

  it("should stand still in the middle when the scrolling stops", () => {
    const { result } = renderHook(() => useStory(ref, desktopStory));
    scrollTo(0.4);
    const { index, head } = result.current;
    const { share } = head;
    expect(index).toBe(indexAt(0.4));
    wait(60_000);
    expect(result.current.index).toBe(index);
    expect(head.share).toBe(share);
  });

  it("should go back the way it came when scrolled up", () => {
    const { result } = renderHook(() => useStory(ref, desktopStory));
    scrollTo(0.6);
    scrollTo(0.2);
    expect(result.current.index).toBe(indexAt(0.2));
    scrollTo(0);
    expect(result.current.index).toBe(OPENING);
  });

  it("should reach the last picture at the end of the page", () => {
    const { result } = renderHook(() => useStory(ref, desktopStory));
    scrollTo(1);
    expect(result.current.index).toBe(frames.length - 1);
  });

  it("should open where a reload lands", () => {
    top = -ROOM * 0.5;
    const { result } = renderHook(() => useStory(ref, desktopStory));
    wait(40);
    expect(result.current.index).toBe(indexAt(0.5));
  });

  it("should play from the picture it skips to, without the ones between", () => {
    const { result } = renderHook(() => useStory(ref, desktopStory));
    scrollTo(0.1);
    const goal = indexAt(0.5);
    const seen = new Set<number>();
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {
      top = -ROOM * 0.5;
      window.dispatchEvent(new Event("scroll"));
    });
    const stop = result.current.head.subscribe(() => seen.add(result.current.index));
    act(() => result.current.skip(startOf(goal), rest + 0.5 * (end - rest)));
    wait(3000);
    stop();
    scroll.mockRestore();
    expect(result.current.index).toBe(goal);
    expect([...seen].filter((index) => index !== indexAt(0.1) && index !== goal)).toEqual([]);
  });

  it("should show finished pictures only when motion is reduced", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { result } = renderHook(() => useStory(ref, desktopStory));
    wait(40);
    expect(result.current.index).toBe(OPENING);
    expect(result.current.head.share).toBe(1);
  });
});
