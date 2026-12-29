/** Loading a sticker's picture: its turn, and what happens when it does not come. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStickerStore } from "../../stores/stickerStore";
import type { MessageSticker } from "../../types";
import StickerPicture from "./StickerPicture";
import { RETRY_MS } from "./usePictureLoad";

const links = vi.hoisted(() => ({ linkRanOut: vi.fn() }));
vi.mock("../../stores/shared/fileLinks", () => links);

const sticker = (id: string, over: Partial<MessageSticker> = {}): MessageSticker => ({ id, file_url: `/f/${id}`, width: 9, height: 9, animated: false, ...over });
const picture = () => document.querySelector("img");
const isMissing = () => !!document.querySelector(".sticker-missing");
const fail = () => fireEvent.error(picture()!);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

// The turns are counted for the whole file, so its clock never goes back.
let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ now: clock });
  // No spread: a pause is exactly as long as it says.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(async () => {
  cleanup();
  // Every test starts with a full burst.
  await vi.advanceTimersByTimeAsync(10_000);
  clock = Date.now();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a picture that does not load", () => {
  it("should be tried again after a pause, with nothing crossed out for a passing failure", async () => {
    render(<StickerPicture sticker={sticker("a")} label="Sticker" />);
    const first = picture();
    fail();
    expect(picture()).toBeNull();
    expect(isMissing()).toBe(false);
    await pass(RETRY_MS[0] - 1);
    expect(picture()).toBeNull();
    await pass(1);
    expect(picture()).not.toBe(first);
    expect(picture()?.getAttribute("src")).toBe("/f/a");
    fireEvent.load(picture()!);
    expect(isMissing()).toBe(false);
  });

  it("should be shown as missing when it keeps failing, and still come back by itself", async () => {
    render(<StickerPicture sticker={sticker("b")} label="Sticker" />);
    for (const wait of RETRY_MS.slice(0, 3)) {
      expect(isMissing()).toBe(false);
      fail();
      await pass(wait);
    }
    expect(isMissing()).toBe(true);
    // The try behind the mark is neither seen nor read out.
    expect(picture()?.hidden).toBe(true);
    expect(picture()?.alt).toBe("");
    fireEvent.load(picture()!);
    expect(isMissing()).toBe(false);
    expect(picture()?.hidden).toBe(false);
    expect(picture()?.alt).toBe("Sticker");
  });

  it.each(["the network", "the socket"])("should stop trying in the end, and start again when %s is back", async (what) => {
    render(<StickerPicture sticker={sticker(`c ${what}`)} label="" />);
    for (const wait of RETRY_MS) {
      fail();
      await pass(wait);
    }
    fail();
    await pass(600_000);
    expect(picture()).toBeNull();
    expect(isMissing()).toBe(true);
    act(() => {
      if (what === "the network") window.dispatchEvent(new Event("online"));
      else useStickerStore.setState((held) => ({ connections: held.connections + 1 }));
    });
    expect(picture()).toBeNull();
    await pass(1_000);
    fireEvent.load(picture()!);
    expect(isMissing()).toBe(false);
  });

  it("should tell of the address each time, and load another one at once", async () => {
    const { rerender } = render(<StickerPicture sticker={sticker("d")} label="" />);
    fail();
    expect(links.linkRanOut).toHaveBeenLastCalledWith("/f/d");
    rerender(<StickerPicture sticker={sticker("d", { file_url: "/f/d?new" })} label="" />);
    expect(picture()?.getAttribute("src")).toBe("/f/d?new");
  });

  it("should never ask for one that was taken down, unless for an admin", () => {
    render(<StickerPicture sticker={sticker("e", { removed: true })} label="" />);
    expect(isMissing()).toBe(true);
    expect(picture()).toBeNull();
    render(<StickerPicture sticker={sticker("e", { removed: true })} label="" forAdmin />);
    expect(picture()?.getAttribute("src")).toBe("/f/e");
  });
});

describe("a long list that is scrolled fast", () => {
  const views = new Map<Element, (isIntersecting: boolean) => void>();
  beforeEach(() => {
    views.clear();
    vi.stubGlobal("IntersectionObserver", class {
      callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.callback = callback; }
      observe(el: Element) { views.set(el, (isIntersecting) => this.callback([{ isIntersecting }])); }
      disconnect() {}
    });
  });
  const boxes = () => Array.from(document.querySelectorAll(".sticker-picture"));
  const show = (from: number, to: number, isNear: boolean) => act(() => { for (const box of boxes().slice(from, to)) views.get(box)?.(isNear); });
  const asked = () => boxes().flatMap((box, i) => box.querySelector("img") ? [i] : []);

  it("should ask for a screenful at once, and never for what flew by before its turn", async () => {
    render(<>{Array.from({ length: 1000 }, (_, i) => <StickerPicture key={i} sticker={sticker(`l${i}`)} label="" />)}</>);
    for (let from = 0; from < 900; from += 100) {
      show(from, from + 100, true);
      await pass(50);
      show(from, from + 100, false);
    }
    const passed = asked().length;
    // A burst of 100, then 25 a second for the 450 ms it took.
    expect(passed).toBeLessThanOrEqual(112);
    show(900, 1000, true);
    await pass(5_000);
    expect(asked().filter((i) => i >= 900)).toHaveLength(100);
    expect(asked()).toHaveLength(passed + 100);
  });

  it("should show what the browser has already without a turn", async () => {
    const many = (from: number) => Array.from({ length: 150 }, (_, i) => <StickerPicture key={from + i} sticker={sticker(`m${i}`)} label="" />);
    const { unmount } = render(<>{many(0)}</>);
    show(0, 150, true);
    await pass(3_000);
    expect(asked()).toHaveLength(150);
    for (const img of document.querySelectorAll("img")) fireEvent.load(img);
    unmount();
    render(<>{many(1000)}</>);
    show(0, 150, true);
    expect(asked()).toHaveLength(150);
  });
});
