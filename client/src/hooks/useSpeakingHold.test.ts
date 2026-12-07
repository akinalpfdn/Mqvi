import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSpeakingHold, SPEAKING_HOLD_MS } from "./useSpeakingHold";

describe("useSpeakingHold", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("should show speech at once", () => {
    const { result, rerender } = renderHook(({ raw }) => useSpeakingHold(raw), { initialProps: { raw: false } });

    rerender({ raw: true });

    expect(result.current).toBe(true);
  });

  it("should keep showing speech for the hold after it stops, then stop", () => {
    const { result, rerender } = renderHook(({ raw }) => useSpeakingHold(raw), { initialProps: { raw: true } });

    rerender({ raw: false });
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(SPEAKING_HOLD_MS));

    expect(result.current).toBe(false);
  });

  it("should not flicker off between syllables", () => {
    const { result, rerender } = renderHook(({ raw }) => useSpeakingHold(raw), { initialProps: { raw: true } });

    rerender({ raw: false });
    act(() => vi.advanceTimersByTime(SPEAKING_HOLD_MS - 50));
    rerender({ raw: true });
    act(() => vi.advanceTimersByTime(100));

    expect(result.current).toBe(true);
  });
});
