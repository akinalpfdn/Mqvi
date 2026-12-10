/**
 * The Android back gesture closes the top layer. A layer that stays open after its back (a drawer
 * closed inside settings, a sheet page going back to its list) must still own the next back.
 */
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBackHandler } from "./useBackHandler";
import { handleBack } from "../utils/backStack";

describe("useBackHandler", () => {
  it("should keep owning the back gesture while the layer stays open", () => {
    const onBack = vi.fn();
    renderHook(() => useBackHandler(onBack, true));

    act(() => {
      expect(handleBack()).toBe(true);
    });
    act(() => {
      expect(handleBack()).toBe(true);
    });

    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("should let the gesture through once the layer has closed", () => {
    const { rerender } = renderHook(({ enabled }) => useBackHandler(() => {}, enabled), {
      initialProps: { enabled: true },
    });

    rerender({ enabled: false });

    expect(handleBack()).toBe(false);
  });
});
