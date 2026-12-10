/**
 * The blur warm-up draws once, shortly after start, then removes itself for good.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import BlurWarmup from "./BlurWarmup";

afterEach(() => {
  vi.useRealTimers();
});

describe("BlurWarmup", () => {
  it("should draw after start-up has settled, then go away", () => {
    vi.useFakeTimers();
    const { container } = render(<BlurWarmup />);
    expect(container.querySelector(".blur-warmup")).toBeNull();

    act(() => vi.advanceTimersByTime(1500));
    expect(container.querySelector(".blur-warmup")).not.toBeNull();

    act(() => vi.advanceTimersByTime(400));
    expect(container.querySelector(".blur-warmup")).toBeNull();

    act(() => vi.advanceTimersByTime(10_000));
    expect(container.querySelector(".blur-warmup")).toBeNull();
  });
});
