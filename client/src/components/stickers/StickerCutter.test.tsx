/** The cutting screen: what a hand or the keys do to the part that is kept. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import type { CutterState, Subject, SubjectFailure } from "../../native/subjectCutter";
import type { StickerLibrary } from "../../types";
import { handleBack } from "../../utils/backStack";
import chatStyles from "../chat/PhoneChat.css?raw";
import stickerStyles from "./stickers.css?raw";
import StickerCutter from "./StickerCutter";

const system = vi.hoisted(() => ({ subjectCutterState: vi.fn<() => Promise<CutterState>>(), findSubject: vi.fn<() => Promise<Subject | SubjectFailure>>() }));
vi.mock("../../native/subjectCutter", () => system);

const limits = { max_edge: 512, min_edge: 16 } as StickerLibrary["limits"];
const onCut = vi.fn();
const onCancel = vi.fn();
/** The picture is 400 by 200 and shown at half its size, away from the corner of the window. */
const at = (x: number, y: number) => ({ clientX: 50 + x / 2, clientY: 30 + y / 2 });

// jsdom has no PointerEvent; the screen only needs a mouse event that says it is the first pointer.
class FakePointer extends MouseEvent {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  constructor(type: string, init: MouseEventInit, id: number) { super(type, init); this.pointerId = id; this.isPrimary = id === 1; }
}
const pointer = (type: string, el: Element, place = at(0, 0), id = 1) =>
  fireEvent(el, new FakePointer(type, { bubbles: true, button: 0, ...place }, id));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  system.subjectCutterState.mockResolvedValue("unsupported");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 30, 200, 100));
  render(<StickerCutter url="blob:x" size={{ width: 400, height: 200 }} limits={limits} onCancel={onCancel} onCut={onCut} />);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const stage = () => document.querySelector(".sticker-cut-stage")!;
const pick = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const add = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add" });
const cut = () => { fireEvent.click(add()); return onCut.mock.lastCall?.[0]; };
function draw(points: [number, number][], end = "pointerup") {
  pointer("pointerdown", stage(), at(...points[0]));
  for (const point of points.slice(1)) pointer("pointermove", stage(), at(...point));
  pointer(end, stage(), at(...points[points.length - 1]));
}
const loop: [number, number][] = [[100, 50], [200, 50], [200, 150], [100, 150]];

it("should take the picture as it is unless told otherwise", () => {
  expect(cut()).toEqual({ shape: "whole" });
});

it("should move the box by its middle and resize it by a handle, in the picture's own pixels", () => {
  pick("Rectangle");
  pointer("pointerdown", document.querySelector('[data-handle="se"]')!, at(380, 190));
  pointer("pointermove", stage(), at(220, 110));
  pointer("pointerup", stage());
  const near = (value: number): number => expect.closeTo(value, 6);
  expect(cut()).toEqual({ shape: "rectangle", box: { x: near(20), y: near(10), width: near(200), height: near(100) } });
  pointer("pointermove", stage(), at(300, 180));
  pointer("pointerdown", document.querySelector(".sticker-cut-box")!, at(100, 50));
  pointer("pointermove", stage(), at(140, 60));
  pointer("pointerup", stage());
  expect(cut().box).toEqual({ x: near(60), y: near(20), width: near(200), height: near(100) });
});

it("should keep a square and a circle even, without handles on their sides, and carry the place between shapes", () => {
  pick("Circle");
  expect(document.querySelectorAll("[data-handle]")).toHaveLength(4);
  expect(cut()).toEqual({ shape: "circle", box: { x: 110, y: 10, width: 180, height: 180 } });
  pick("Ellipse");
  expect(document.querySelectorAll("[data-handle]")).toHaveLength(8);
  expect(cut()).toEqual({ shape: "ellipse", box: { x: 110, y: 10, width: 180, height: 180 } });
});

it("should move and resize by the arrow keys", () => {
  pick("1:1");
  const box = screen.getByRole("group", { name: /Arrow keys/ });
  fireEvent.keyDown(box, { key: "ArrowRight" });
  fireEvent.keyDown(box, { key: "ArrowUp", shiftKey: true });
  expect(cut().box).toEqual({ x: 118, y: 10, width: 172, height: 172 });
});

it("should cut along a drawn line, and go back one line at a time", () => {
  pick("Freehand");
  expect(add().disabled).toBe(true);
  draw(loop);
  expect(cut()).toEqual({ shape: "freehand", points: loop.map(([x, y]) => ({ x, y })) });
  draw([[10, 10], [60, 10], [60, 60]]);
  expect(cut().points).toHaveLength(3);
  pick("Undo");
  expect(cut().points).toHaveLength(4);
  pick("Undo");
  expect(add().disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("should keep the line before a tap, or before one the system took away", () => {
  pick("Freehand");
  draw(loop);
  draw([[20, 20]]);
  draw([[10, 10], [60, 10], [60, 60]], "pointercancel");
  expect(cut().points).toHaveLength(4);
});

it("should not add a line that is still being drawn, nor leave the picture with it", () => {
  pick("Freehand");
  draw(loop);
  pointer("pointerdown", stage(), at(10, 10));
  pointer("pointermove", stage(), at(9999, -500));
  pointer("pointermove", stage(), at(9999, 9999));
  expect(add().disabled).toBe(true);
  pointer("pointerup", stage());
  expect(cut().points).toEqual([{ x: 10, y: 10 }, { x: 400, y: 0 }, { x: 400, y: 200 }]);
});

it("should leave without a cut", () => {
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onCut).not.toHaveBeenCalled();
});

it("should say so and not add a picture too thin for a sticker", () => {
  cleanup();
  render(<StickerCutter url="blob:x" size={{ width: 8000, height: 100 }} limits={limits} onCancel={onCancel} onCut={onCut} />);
  expect(add().disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("too small or too thin");
  pick("1:1");
  expect(add().disabled).toBe(false);
});

it("should size and move the box with two fingers, and not jump when one of them lifts", () => {
  pick("Rectangle");
  pointer("pointerdown", stage(), at(150, 100));
  pointer("pointerdown", stage(), at(250, 100), 2);
  pointer("pointermove", stage(), at(175, 100));
  pointer("pointermove", stage(), at(225, 100), 2);
  pointer("pointerup", stage(), at(225, 100), 2);
  pointer("pointermove", stage(), at(20, 20));
  pointer("pointerup", stage(), at(20, 20));
  const near = (value: number): number => expect.closeTo(value, 6);
  expect(cut().box).toEqual({ x: near(110), y: near(55), width: near(180), height: near(90) });
});

it("should take a single finger for one, even if the lift of an earlier one never came", () => {
  pick("Rectangle");
  pointer("pointerdown", stage(), at(150, 100));
  pointer("pointerdown", stage(), at(250, 100), 2);
  pointer("pointerup", stage(), at(150, 100));
  pointer("pointerdown", document.querySelector(".sticker-cut-box")!, at(100, 100));
  pointer("pointermove", stage(), at(110, 105));
  const near = (value: number): number => expect.closeTo(value, 6);
  expect(cut().box).toEqual({ width: near(360), height: near(180), x: near(30), y: near(15) });
});

it("should drop a line when a second finger lands", () => {
  pick("Freehand");
  draw(loop);
  pointer("pointerdown", stage(), at(10, 10));
  pointer("pointermove", stage(), at(200, 10));
  pointer("pointermove", stage(), at(200, 190));
  pointer("pointerdown", stage(), at(300, 100), 2);
  pointer("pointerup", stage(), at(200, 190));
  pointer("pointerup", stage(), at(300, 100), 2);
  expect(cut().points).toHaveLength(4);
});

describe("the automatic cut", () => {
  const subject = { picture: Object.assign(new Image(), { src: "data:cut" }), box: { x: 50, y: 20, width: 100, height: 150 } };
  const hint = () => screen.getByRole("status").textContent;
  async function open(state: CutterState) {
    cleanup();
    system.subjectCutterState.mockResolvedValue(state);
    render(<StickerCutter url="blob:x" size={{ width: 400, height: 200 }} limits={limits} onCancel={onCancel} onCut={onCut} />);
    await act(async () => {});
  }

  it("should be offered only where the system has it", async () => {
    await open("unsupported");
    expect(screen.queryByRole("button", { name: "Automatic" })).toBeNull();
    await open("ready");
    expect(screen.getByRole("button", { name: "Automatic" })).toBeTruthy();
    expect(system.findSubject).not.toHaveBeenCalled();
  });

  it("should be seen before it is added, and looked for once", async () => {
    let answer!: (found: Subject) => void;
    system.findSubject.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await open("ready");
    pick("Automatic");
    expect(add().disabled).toBe(true);
    expect(hint()).toContain("Looking");
    await act(async () => answer(subject));
    expect(document.querySelector(".sticker-cut-subject")?.getAttribute("src")).toBe("data:cut");
    expect(cut()).toEqual({ shape: "auto", ...subject });
    pick("As it is");
    pick("Automatic");
    expect(system.findSubject).toHaveBeenCalledTimes(1);
  });

  it.each<[SubjectFailure, string]>([["none", "No clear subject"], ["failed", "could not be removed"], ["slow", "could not be removed"]])(
    "should say why there is none (%s), leave the other shapes usable, and try again when asked", async (failure, text) => {
      system.findSubject.mockResolvedValueOnce(failure).mockResolvedValueOnce(subject);
      await open("ready");
      await act(async () => { pick("Automatic"); });
      expect(hint()).toContain(text);
      expect(add().disabled).toBe(true);
      pick("Circle");
      expect(add().disabled).toBe(false);
      pick("Automatic");
      await act(async () => { pick("Try again"); });
      expect(cut().shape).toBe("auto");
    });

  it("should go on by itself once the phone has the model", async () => {
    vi.useFakeTimers();
    try {
      system.findSubject.mockResolvedValueOnce("downloading").mockResolvedValueOnce(subject);
      await open("downloading");
      await act(async () => { pick("Automatic"); });
      expect(hint()).toContain("still getting this ready");
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(system.findSubject).toHaveBeenCalledTimes(1);
      system.subjectCutterState.mockResolvedValue("ready");
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(cut().shape).toBe("auto");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("in a narrow window", () => {
  const trigger = () => screen.getByRole("button", { name: /^How to cut/ });
  beforeEach(() => {
    cleanup();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("520px"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<StickerCutter url="blob:x" size={{ width: 400, height: 200 }} limits={limits} onCancel={onCancel} onCut={onCut} />);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("should name the chosen shape and list every other in a menu", () => {
    expect(trigger()).toHaveTextContent("As it is");
    fireEvent.click(trigger());
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["As it is", "1:1", "Rectangle", "Circle", "Ellipse", "Freehand"]);
    fireEvent.click(screen.getByRole("option", { name: "Circle" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger()).toHaveTextContent("Circle");
    expect(cut().shape).toBe("circle");
  });

  it("should close alone on Escape, Back or a press beside it, and keep the shape", () => {
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    const ways = [() => fireEvent.keyDown(document.activeElement!, { key: "Escape" }), () => { handleBack(); },
      () => pointer("pointerdown", stage())];
    for (const close of ways) {
      fireEvent.click(trigger());
      expect(screen.getByRole("listbox")).toBeTruthy();
      act(() => { close(); });
      expect(screen.queryByRole("listbox")).toBeNull();
    }
    document.removeEventListener("keydown", heard);
    expect(heard).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(cut()).toEqual({ shape: "whole" });
  });
});

it("should leave no bubble around a sticker, the user's own included, whichever stylesheet comes last", () => {
  // Classes and attributes of a selector, which decide between two rules that both apply.
  const weight = (selector: string) => (selector.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length;
  const without = /^(.*\.bubble-sticker) \{ background: none;/m.exec(stickerStyles)![1];
  const coloured = Array.from(chatStyles.matchAll(/^\s*(\.chat-bubbles[^{,]*\.msg-body)(?:,[^{]*)? \{[^}]*(?:background|--bubble-surface):/gm), ([, selector]) => selector);
  expect(coloured).toContain('.chat-bubbles [data-side="out"] .msg-body');
  for (const selector of coloured) expect(weight(without)).toBeGreaterThan(weight(selector));
});
