import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MobileBottomSheet from "./MobileBottomSheet";

function mount() {
  const close = vi.fn();
  const back = vi.fn();
  const view = render(
    <MobileBottomSheet isOpen onClose={close} onBack={back}>
      <div data-testid="list"><button>Action</button></div>
      <input type="search" />
    </MobileBottomSheet>,
  );
  const button = screen.getByRole("button");
  const sheet = button.closest<HTMLElement>(".mobile-bottom-sheet")!;
  return { ...view, close, back, sheet, button };
}

function pull(target: Element, dy: number, dx = 0) {
  fireEvent.touchStart(target, { touches: [{ clientX: 10, clientY: 100 }] });
  return fireEvent.touchMove(target, { touches: [{ clientX: 10 + dx, clientY: 100 + dy }] });
}

describe("bottom sheet pull to dismiss", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("follows a drag over an action and dismisses the whole sheet, not one page", () => {
    const { button, sheet, close, back } = mount();
    expect(pull(button, 150)).toBe(false);
    expect(sheet.style.transform).toBe("translateY(150px)");
    expect(close).not.toHaveBeenCalled();
    fireEvent.touchEnd(button);
    expect(close).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });

  it("returns to rest on a short drag, cancellation, or reversal", () => {
    const { button, sheet, close } = mount();
    pull(button, 20);
    fireEvent.touchEnd(button);
    expect(sheet.style.transform).toBe("");
    pull(button, 160);
    fireEvent.touchCancel(button);
    expect(sheet.style.transform).toBe("");
    pull(button, 160);
    fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 95 }] });
    fireEvent.touchEnd(button);
    expect(sheet.style.transform).toBe("");
    expect(close).not.toHaveBeenCalled();
  });

  it("leaves a scrolled list in control until a new gesture starts at the top", () => {
    const { button, sheet, close } = mount();
    for (const scroller of [sheet, screen.getByTestId("list")]) {
      scroller.scrollTop = 15;
      expect(pull(button, 100)).toBe(true);
      scroller.scrollTop = 0;
      fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 300 }] });
      fireEvent.touchEnd(button);
      expect(close).not.toHaveBeenCalled();
    }
    pull(button, 150);
    fireEvent.touchEnd(button);
    expect(close).toHaveBeenCalledOnce();
  });

  it("leaves text fields, upward and horizontal gestures, and multi-touch alone", () => {
    const { button, close, sheet } = mount();
    expect(pull(screen.getByRole("searchbox"), 140)).toBe(true);
    expect(pull(button, -100)).toBe(true);
    expect(pull(button, 120, 160)).toBe(true);
    pull(button, 120);
    fireEvent.touchStart(button, { touches: [{}, {}] });
    fireEvent.touchEnd(button);
    expect(sheet.style.transform).toBe("");
    expect(close).not.toHaveBeenCalled();
  });

  it("cancels a pending animated close if the sheet unmounts first", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const { button, sheet, close, unmount } = mount();
    const slide = { cancel: vi.fn(), onfinish: null };
    Object.defineProperty(sheet, "animate", { value: () => slide });
    pull(button, 160);
    fireEvent.touchEnd(button);
    expect(slide.onfinish).toBeTypeOf("function");
    unmount();
    expect(slide.cancel).toHaveBeenCalledOnce();
    expect(slide.onfinish).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });
});

it("restores the conversation depth on pull cancellation and releases it on dismissal", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const close = vi.fn();
  const { unmount } = render(
    <div className="phone-stack">
      <div className="phone-page" data-testid="chat" />
      <MobileBottomSheet liftChat isOpen onClose={close}><button>Reply</button></MobileBottomSheet>
    </div>
  );
  const page = screen.getByTestId("chat");
  const button = screen.getByText("Reply");
  const sheet = button.closest<HTMLElement>(".mobile-bottom-sheet")!;
  const slide = { cancel: vi.fn(), onfinish: null as (() => void) | null };
  Object.defineProperty(sheet, "offsetHeight", { value: 300 });
  Object.defineProperty(sheet, "animate", { value: () => slide });
  const atRest = page.style.scale;
  pull(button, 40);
  expect(Number(page.style.scale)).toBeGreaterThan(Number(atRest));
  const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(88);
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  try {
    fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 155 }] });
    fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 165 }] });
    expect(raf).toHaveBeenCalledOnce();
    raf.mock.calls[0][0](16);
    expect(sheet.style.transform).toBe("translateY(65px)");
    fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 180 }] });
    fireEvent.touchCancel(button);
    expect(cancel).toHaveBeenCalledWith(88);
    expect(page.style.scale).toBe(atRest);
  } finally {
    raf.mockRestore();
    cancel.mockRestore();
  }
  fireEvent.click(document.querySelector(".mobile-bottom-sheet-backdrop")!);
  expect(close).not.toHaveBeenCalled();
  expect(page.style.scale).toBe("1");
  slide.onfinish?.();
  expect(close).toHaveBeenCalledOnce();
  unmount();
  expect(page.style.scale).toBe("");
});
