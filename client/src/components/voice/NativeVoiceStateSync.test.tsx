/**
 * On iOS the voice user menu's volume and local mute only wrote the store, which nothing applied to
 * the native room; a moderator's deafen did not reach it either. They reach the plugin now.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import type { RemoteAudioGains } from "../../utils/remoteAudioGain";

type Share = { userId: string; identity: string; trackName: string };
const { setRemoteVolumes, setAudioProcessing, setWatched, shareListeners } = vi.hoisted(() => ({
  setRemoteVolumes: vi.fn<(gains: RemoteAudioGains) => Promise<void>>(async () => {}),
  setAudioProcessing: vi.fn<(settings: unknown) => Promise<void>>(async () => {}),
  setWatched: vi.fn<(userIds: string[]) => Promise<void>>(async () => {}),
  shareListeners: new Set<(shares: Share[]) => void>(),
}));
vi.mock("../../utils/nativePlugins", () => ({
  nativeVoiceSetRemoteVolumes: setRemoteVolumes,
  nativeVoiceSetAudioProcessing: setAudioProcessing,
  nativeVoiceSetWatchedScreenShares: setWatched,
  onNativeVoiceScreenShares: async (handler: (shares: Share[]) => void) => {
    shareListeners.add(handler);
    handler([]);
    return () => shareListeners.delete(handler);
  },
  nativeVoiceRtt: async () => null,
}));
vi.mock("../../stores/voiceStore", async () => {
  const { create } = await import("zustand");
  return {
    useVoiceStore: create(() => ({
      userVolumes: {} as Record<string, number>,
      screenShareVolumes: {} as Record<string, number>,
      masterVolume: 100,
      isDeafened: false,
      isServerDeafened: false,
      noiseReductionMode: "standard",
      micSensitivity: 50,
      inputVolume: 100,
      watchingScreenShares: {} as Record<string, boolean>,
      nativeScreenShares: [] as Share[],
      currentVoiceChannelId: "vc",
      voiceStates: {} as Record<string, { user_id: string; is_streaming: boolean }[]>,
      setNativeScreenShares: vi.fn(),
      dropWatchScreenShare: vi.fn(),
    })),
  };
});

import NativeVoiceStateSync from "./NativeVoiceStateSync";
import { useVoiceStore } from "../../stores/voiceStore";

function lastGains() {
  return setRemoteVolumes.mock.lastCall?.[0];
}

function publishShares(shares: Share[]) {
  act(() => shareListeners.forEach((listener) => listener(shares)));
}

beforeEach(() => {
  setRemoteVolumes.mockClear();
  setAudioProcessing.mockClear();
  setWatched.mockClear();
  shareListeners.clear();
  useVoiceStore.setState({
    watchingScreenShares: {},
    voiceStates: {},
    setNativeScreenShares: vi.fn((shares: Share[]) => useVoiceStore.setState({ nativeScreenShares: shares })),
    dropWatchScreenShare: vi.fn(),
    userVolumes: { alice: 150 },
    screenShareVolumes: {},
    masterVolume: 100,
    isDeafened: false,
    isServerDeafened: false,
  });
});

describe("native voice volumes", () => {
  it("gives the native room the saved volumes on joining", () => {
    render(<NativeVoiceStateSync />);

    expect(lastGains()).toEqual({ microphone: { alice: 1.5 }, screenShare: {}, fallback: 1 });
  });

  it("follows the volume slider and the local mute", () => {
    render(<NativeVoiceStateSync />);

    act(() => useVoiceStore.setState({ userVolumes: { alice: 50 } }));
    expect(lastGains()?.microphone.alice).toBe(0.5);

    // What toggleLocalMute writes.
    act(() => useVoiceStore.setState({ userVolumes: { alice: 0 } }));
    expect(lastGains()?.microphone.alice).toBe(0);
  });

  // The native engines silence a moderator's deafen themselves from their participant attribute, so a lift
  // applies while the page sleeps. Folded in here, the gains they fall back to after a lift would be zero.
  it("leaves a moderator's deafen to the native engine", () => {
    render(<NativeVoiceStateSync />);
    const before = lastGains();

    act(() => useVoiceStore.setState({ isServerDeafened: true }));

    expect(lastGains()).toEqual(before);
    expect(before?.fallback).toBeGreaterThan(0);
  });

  it("still silences everyone when you deafen yourself", () => {
    render(<NativeVoiceStateSync />);

    act(() => useVoiceStore.setState({ isDeafened: true }));

    expect(lastGains()).toEqual({ microphone: { alice: 0 }, screenShare: {}, fallback: 0 });
  });
});

describe("native mic chain", () => {
  it("gives the native mic chain the voice settings on joining", () => {
    useVoiceStore.setState({ noiseReductionMode: "standard", micSensitivity: 50, inputVolume: 100 });

    render(<NativeVoiceStateSync />);

    expect(setAudioProcessing).toHaveBeenLastCalledWith({ mode: "standard", sensitivity: 50, inputVolume: 100 });
  });

  it("follows noise reduction, sensitivity and input volume as they change", () => {
    render(<NativeVoiceStateSync />);

    act(() => useVoiceStore.setState({ noiseReductionMode: "strong", micSensitivity: 80, inputVolume: 150 }));

    expect(setAudioProcessing).toHaveBeenLastCalledWith({ mode: "strong", sensitivity: 80, inputVolume: 150 });
  });

  it("says nothing where the native plugin has no mic chain yet", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    setAudioProcessing.mockRejectedValueOnce(Object.assign(new Error("not implemented"), { code: "UNIMPLEMENTED" }));

    render(<NativeVoiceStateSync />);
    await act(async () => {});

    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("native screen shares", () => {
  const bobShare: Share = { userId: "bob", identity: "bob_ss", trackName: "screen" };

  it("tells the native room which shares to receive, and follows the watch list", () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });

    render(<NativeVoiceStateSync />);
    expect(setWatched).toHaveBeenLastCalledWith(["bob"]);

    act(() => useVoiceStore.setState({ watchingScreenShares: {} }));
    expect(setWatched).toHaveBeenLastCalledWith([]);
  });

  it("puts the room's published shares in the store and clears them on leaving", async () => {
    const { unmount } = render(<NativeVoiceStateSync />);
    await act(async () => {});

    publishShares([bobShare]);
    expect(useVoiceStore.getState().nativeScreenShares).toEqual([bobShare]);

    unmount();
    expect(useVoiceStore.getState().nativeScreenShares).toEqual([]);
  });

  it("stops watching a share that went away when its sharer stopped sharing", async () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true }, voiceStates: { vc: [{ user_id: "bob", is_streaming: false } as never] } });
    render(<NativeVoiceStateSync />);
    await act(async () => {});
    publishShares([bobShare]);

    publishShares([]);

    expect(useVoiceStore.getState().dropWatchScreenShare).toHaveBeenCalledWith("bob");
  });

  it("keeps watching through a restart while the sharer still shows as sharing", async () => {
    vi.useFakeTimers();
    useVoiceStore.setState({ watchingScreenShares: { bob: true }, voiceStates: { vc: [{ user_id: "bob", is_streaming: true } as never] } });
    render(<NativeVoiceStateSync />);
    await act(async () => {});
    publishShares([bobShare]);

    publishShares([]);
    publishShares([bobShare]);
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(useVoiceStore.getState().dropWatchScreenShare).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
