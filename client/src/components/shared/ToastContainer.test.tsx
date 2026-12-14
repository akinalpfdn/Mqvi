/**
 * The toast stack at the bottom right, and what App puts at its head (the stream focus offer).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "../../i18n";

import ToastContainer from "./ToastContainer";
import { useToastStore } from "../../stores/toastStore";

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
});

describe("the toast stack", () => {
  it("should render nothing with no toasts and nothing at its head", () => {
    const { container } = render(<ToastContainer />);

    expect(container).toBeEmptyDOMElement();
  });

  it("should show what it is given at its head, with no toasts", () => {
    render(<ToastContainer leading={<div role="status">offer</div>} />);

    expect(screen.getByRole("status")).toHaveTextContent("offer");
  });

  it("only dismisses the pulled capsule and keeps the offer, close button and deadlines independent", () => {
    vi.useFakeTimers();
    try {
      const { addToast } = useToastStore.getState();
      addToast("info", "First", 1000);
      addToast("success", "Second");
      addToast("warning", "Third");
      const { container } = render(<div inert><ToastContainer leading={<div role="status">offer</div>} /></div>);
      const [first, second, third] = screen.getAllByRole("alert");
      expect(container).not.toContainElement(first);
      expect([first, second, third].map((el) => el.querySelector("span")?.textContent)).toEqual(["First", "Second", "Third"]);
      const pointer = { pointerId: 2, clientX: 50, clientY: 200, button: 0 };
      const pull = (distance: number) => {
        fireEvent.pointerDown(second, pointer);
        fireEvent.pointerMove(second, { ...pointer, clientY: 200 + distance });
      };
      pull(22);
      fireEvent.pointerUp(second, { ...pointer, clientY: 222 });
      expect(second.style.translate).toBe("");
      pull(60);
      fireEvent.pointerCancel(second, pointer);
      expect(second).not.toHaveClass("toast-exiting");
      pull(60);
      expect(second.style.translate).toBe("0 60px");
      fireEvent.pointerUp(second, { ...pointer, clientY: 260 });
      expect(second).toHaveClass("toast-exiting");
      act(() => vi.advanceTimersByTime(300));
      expect(screen.getAllByRole("alert")).toEqual([first, third]);
      fireEvent.click(screen.getAllByRole("button")[1]);
      act(() => vi.advanceTimersByTime(700));
      expect(first).toHaveClass("toast-exiting");
      expect(third).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(300));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent("offer");
    } finally {
      vi.useRealTimers();
    }
  });
});
