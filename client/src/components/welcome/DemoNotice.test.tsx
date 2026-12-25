import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import DemoNotice from "./DemoNotice";

/** Where the parts of the drawn app lie: 100 px wide, one under the other. The cover lies over the first button. */
const ROWS: Record<string, number> = { first: 0, second: 1, cover: 0 };
let isCovered = false;
let asked = 0;

function Page({ picture }: { picture: number }) {
  const stage = useRef<HTMLDivElement>(null);
  return (
    <MemoryRouter>
      <div ref={stage} data-testid="stage">
        <div className="welcome-app" inert>
          <button type="button" id="first" data-go="why" />
          <button type="button" id="second" data-go="features" />
          <div id="cover" />
        </div>
        <DemoNotice stage={stage} picture={picture} />
      </div>
    </MemoryRouter>
  );
}

beforeEach(() => {
  isCovered = false;
  asked = 0;
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const row = ROWS[this.id];
    return row === undefined ? new DOMRect() : new DOMRect(0, row * 50, 100, 40);
  });
  document.elementFromPoint = (x, y) => {
    asked++;
    const id = x > 100 ? "stage" : y < 40 ? (isCovered ? "cover" : "first") : y >= 50 && y < 90 ? "second" : "stage";
    return document.getElementById(id) ?? document.querySelector("[data-testid='stage']");
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function open() {
  const view = render(<Page picture={1} />);
  const stage = view.getByTestId("stage");
  const move = (clientX: number, clientY: number) => {
    fireEvent(stage, Object.assign(new MouseEvent("pointermove", { bubbles: true, clientX, clientY }), { pointerType: "mouse" }));
    act(() => { vi.advanceTimersToNextFrame(); });
    return stage.hasAttribute("data-pointing");
  };
  return { ...view, move };
}

it("should show over which parts of the drawn app something can be pressed", () => {
  const { move } = open();
  expect(move(10, 10)).toBe(true);
  expect(move(10, 45)).toBe(false);
  expect(move(10, 60)).toBe(true);
  expect(move(300, 60)).toBe(false);
});

it("should not wake the drawn app where there is nothing to press", () => {
  const { move } = open();
  for (let x = 200; x < 300; x++) move(x, 10);
  expect(asked).toBe(0);
});

it("should wake it once for each control and not on every step over it", () => {
  const { move } = open();
  for (let x = 0; x < 90; x++) move(x, 10);
  expect(asked).toBe(1);
  for (let x = 0; x < 90; x++) move(x, 60);
  expect(asked).toBe(2);
});

it("should ask again when the story has gone on under a resting mouse", () => {
  const { move, rerender } = open();
  expect(move(10, 10)).toBe(true);
  isCovered = true;
  rerender(<Page picture={2} />);
  expect(move(11, 10)).toBe(false);
});
