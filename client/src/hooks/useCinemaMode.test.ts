/** Cinema mode is a TV: sideways, and the status bar out of the way until it ends. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({
  hideStatusBar: vi.fn(async () => {}),
  showStatusBar: vi.fn(async () => {}),
}));
vi.mock("../utils/systemBars", () => h);
vi.mock("../utils/orientation", () => ({ enterLandscape: vi.fn(async () => {}), restoreOrientation: vi.fn(async () => {}) }));
vi.mock("../utils/constants", () => ({ isCapacitor: () => false }));

import { useCinemaMode } from "./useCinemaMode";
import { handleBack, pushBackHandler, BackPriority } from "../utils/backStack";

beforeEach(() => vi.clearAllMocks());

describe("cinema mode and the status bar", () => {
  it("should hide the status bar on entering and bring it back on leaving", () => {
    const { result } = renderHook(() => useCinemaMode({ current: null }));

    act(() => result.current.enter());
    expect(h.hideStatusBar).toHaveBeenCalledTimes(1);

    act(() => result.current.exit());
    expect(h.showStatusBar).toHaveBeenCalledTimes(1);
  });

  it("should bring the status bar back when the stream goes away in cinema mode", () => {
    const { result, unmount } = renderHook(() => useCinemaMode({ current: null }));
    act(() => result.current.enter());

    unmount();

    expect(h.showStatusBar).toHaveBeenCalledTimes(1);
  });

  it("should leave the status bar alone when it never entered", () => {
    const { unmount } = renderHook(() => useCinemaMode({ current: null }));

    unmount();

    expect(h.showStatusBar).not.toHaveBeenCalled();
  });
});

it("consumes back before the underlying room can minimize", () => {
  const minimize = vi.fn();
  const remove = pushBackHandler(minimize, BackPriority.Page);
  try {
    const { result } = renderHook(() => useCinemaMode({ current: null }));
    act(() => result.current.enter());
    act(() => { handleBack(); });
    expect(result.current.isCinema).toBe(false);
    expect(minimize).not.toHaveBeenCalled();
    act(() => { handleBack(); });
    expect(minimize).toHaveBeenCalledOnce();
  } finally {
    remove();
  }
});
