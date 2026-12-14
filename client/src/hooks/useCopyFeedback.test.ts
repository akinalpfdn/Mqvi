import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useCopyFeedback } from "./useCopyFeedback";

it("ignores superseded clipboard results and clears the success mark", () => {
  vi.useFakeTimers();
  const view = renderHook(useCopyFeedback);
  try {
    const stale = view.result.current.beginCopy();
    const complete = view.result.current.beginCopy();
    act(() => stale());
    expect(view.result.current.copied).toBe(false);
    act(() => complete());
    expect(view.result.current.copied).toBe(true);
    act(() => vi.advanceTimersByTime(1500));
    expect(view.result.current.copied).toBe(false);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});
