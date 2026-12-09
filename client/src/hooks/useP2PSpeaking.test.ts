/** Who is speaking in a DM call: the engine's levels against the threshold, muted mic never. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useP2PSpeaking, SPEAKING_LEVEL } from "./useP2PSpeaking";
import { useP2PCallStore } from "../stores/p2pCallStore";
import type { CallMediaEngine } from "../call/CallMediaEngine";
import type { P2PCall } from "../types";

let levels = { local: 0 as number | null, remote: 0 as number | null };

function inCall(over: Partial<{ isMuted: boolean; status: P2PCall["status"] }> = {}) {
  useP2PCallStore.setState({
    engine: { audioLevels: async () => levels } as unknown as CallMediaEngine,
    activeCall: { id: "c1", status: over.status ?? "active" } as P2PCall,
    isMuted: over.isMuted ?? false,
  });
}

async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

describe("useP2PSpeaking", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    levels = { local: 0, remote: 0 };
  });
  afterEach(() => {
    vi.useRealTimers();
    useP2PCallStore.setState({ engine: null, activeCall: null, isMuted: false });
  });

  // Review 2026-12-09: Android's native engine pays a bridge call and a full stats report per poll.
  it("should poll at the engine's own pace when it names one", async () => {
    const audioLevels = vi.fn(async () => levels);
    useP2PCallStore.setState({
      engine: { audioLevels, audioLevelPollMs: 250 } as unknown as CallMediaEngine,
      activeCall: { id: "c1", status: "active" } as P2PCall,
      isMuted: false,
    });
    renderHook(() => useP2PSpeaking());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(audioLevels).toHaveBeenCalledTimes(4);
  });

  it("should ring the side that speaks", async () => {
    inCall();
    levels = { local: 0, remote: SPEAKING_LEVEL * 5 };
    const { result } = renderHook(() => useP2PSpeaking());

    await poll();

    expect(result.current).toEqual({ isLocalSpeaking: false, isRemoteSpeaking: true });
  });

  it("should ring this side when its mic sends speech", async () => {
    inCall();
    levels = { local: SPEAKING_LEVEL * 5, remote: 0 };
    const { result } = renderHook(() => useP2PSpeaking());

    await poll();

    expect(result.current.isLocalSpeaking).toBe(true);
  });

  it("should not ring a muted mic", async () => {
    inCall({ isMuted: true });
    levels = { local: SPEAKING_LEVEL * 5, remote: 0 };
    const { result } = renderHook(() => useP2PSpeaking());

    await poll();

    expect(result.current.isLocalSpeaking).toBe(false);
  });

  it("should not ring a pause below the threshold", async () => {
    inCall();
    levels = { local: SPEAKING_LEVEL / 2, remote: SPEAKING_LEVEL / 2 };
    const { result } = renderHook(() => useP2PSpeaking());

    await poll();

    expect(result.current).toEqual({ isLocalSpeaking: false, isRemoteSpeaking: false });
  });

  it("should not ring before the call is answered", async () => {
    inCall({ status: "ringing" });
    levels = { local: SPEAKING_LEVEL * 5, remote: SPEAKING_LEVEL * 5 };
    const { result } = renderHook(() => useP2PSpeaking());

    await poll();

    expect(result.current).toEqual({ isLocalSpeaking: false, isRemoteSpeaking: false });
  });
});
