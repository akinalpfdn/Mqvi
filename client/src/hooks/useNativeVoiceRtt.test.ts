import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";

const rtt = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("../utils/nativePlugins", () => ({ nativeVoiceRtt: rtt.fn }));

import { useNativeVoiceRtt, NATIVE_RTT_POLL_MS } from "./useNativeVoiceRtt";
import { useVoiceStore } from "../stores/voiceStore";

describe("useNativeVoiceRtt", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rtt.fn.mockReset();
    useVoiceStore.setState({ rtt: 0 });
  });
  afterEach(() => vi.useRealTimers());

  it("should show the native room's ping in the user bar, and keep it current", async () => {
    rtt.fn.mockResolvedValueOnce(42).mockResolvedValueOnce(57);
    renderHook(() => useNativeVoiceRtt());
    await vi.advanceTimersByTimeAsync(0);
    expect(useVoiceStore.getState().rtt).toBe(42);

    await vi.advanceTimersByTimeAsync(NATIVE_RTT_POLL_MS);

    expect(useVoiceStore.getState().rtt).toBe(57);
  });

  it("should keep the last ping while the room has none yet", async () => {
    useVoiceStore.setState({ rtt: 42 });
    rtt.fn.mockResolvedValue(null);
    renderHook(() => useNativeVoiceRtt());

    await vi.advanceTimersByTimeAsync(NATIVE_RTT_POLL_MS);

    expect(useVoiceStore.getState().rtt).toBe(42);
  });

  // The iOS plugin has no getRtt yet: one failed call, not one every few seconds.
  it("should stop asking where the native plugin cannot answer", async () => {
    rtt.fn.mockRejectedValue(new Error("UNIMPLEMENTED"));
    renderHook(() => useNativeVoiceRtt());

    await vi.advanceTimersByTimeAsync(NATIVE_RTT_POLL_MS * 5);

    expect(rtt.fn).toHaveBeenCalledTimes(1);
  });

  it("should stop asking once voice ends", async () => {
    rtt.fn.mockResolvedValue(30);
    const { unmount } = renderHook(() => useNativeVoiceRtt());
    await vi.advanceTimersByTimeAsync(0);

    unmount();
    await vi.advanceTimersByTimeAsync(NATIVE_RTT_POLL_MS * 3);

    expect(rtt.fn).toHaveBeenCalledTimes(1);
  });
});
