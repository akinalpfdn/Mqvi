/** The cutting screen: what a hand or the keys do to the part that is kept. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import type { StickerLibrary } from "../../types";
import StickerCutter from "./StickerCutter";

const limits = { max_edge: 512, min_edge: 16 } as StickerLibrary["limits"];
const onCut = vi.fn();
const onCancel = vi.fn();
/** The picture is 400 by 200 and shown at half its size, away from the corner of the window. */
const at = (x: number, y: number) => ({ clientX: 50 + x / 2, clientY: 30 + y / 2 });

// jsdom has no PointerEvent; the screen only needs a mouse event that says it is the first pointer.
class FakePointer extends MouseEvent { readonly isPrimary = true; readonly pointerId = 1; }
const pointer = (type: string, el: Element, place = at(0, 0)) => fireEvent(el, new FakePointer(type, { bubbles: true, button: 0, ...place }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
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
