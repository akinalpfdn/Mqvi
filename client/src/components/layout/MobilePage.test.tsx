import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { handleBack, pushBackHandler } from "../../utils/backStack";
import MobilePage from "./MobilePage";

const platform = vi.hoisted(() => ({ name: "ios" }));
vi.mock("../../utils/constants", () => ({ getCapacitorPlatform: () => platform.name }));

function setup() {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const back = vi.fn();
  render(<div className="phone-stack"><MobilePage onBack={back}>Detail</MobilePage></div>);
  const page = screen.getByText("Detail");
  vi.spyOn(page, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
  const start = (clientX = 8) => fireEvent.touchStart(page, { touches: [{ clientX, clientY: 50 }] });
  const move = (clientX: number, clientY = 50) => fireEvent.touchMove(page, { touches: [{ clientX, clientY }] });
  const end = () => fireEvent.touchEnd(page);
  return { page, back, start, move, end };
}

afterEach(() => {
  platform.name = "ios";
  vi.unstubAllGlobals();
});

describe("phone detail", () => {
  it("tracks the finger from the left edge, then returns only past the threshold", () => {
    const { page, back, start, move, end } = setup();
    start();
    move(70);
    expect(page.style.transform).toBe("translateX(62px)");
    expect(page.parentElement?.style.getPropertyValue("--phone-reveal")).toBe("62px");
    end();
    expect(page.style.transform).toBe("");
    expect(page.parentElement?.style.getPropertyValue("--phone-reveal")).toBe("");
    expect(back).not.toHaveBeenCalled();
    start();
    move(180);
    end();
    expect(back).toHaveBeenCalledOnce();
  });

  it("discards vertical, cancelled and non-edge gestures", () => {
    const { page, back, start, move, end } = setup();
    start();
    move(10, 85);
    move(220);
    end();
    start(60);
    move(240);
    end();
    start();
    move(240);
    fireEvent.touchCancel(page);
    expect(page.style.transform).toBe("");
    expect(back).not.toHaveBeenCalled();
  });

  it("leaves Android edges to the system and closes a layer before its page", () => {
    platform.name = "android";
    const { back, start, move, end } = setup();
    start();
    move(240);
    end();
    const close = vi.fn();
    pushBackHandler(close);
    act(() => { handleBack(); });
    expect(close).toHaveBeenCalledOnce();
    expect(back).not.toHaveBeenCalled();
    act(() => { handleBack(); });
    expect(back).toHaveBeenCalledOnce();
  });
});
