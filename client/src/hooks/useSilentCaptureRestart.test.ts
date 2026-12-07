/**
 * The silent-capture watch wired to a mic: what it reopens, and what it does when a reopen fails.
 * LiveKit's restart stops the old capture before it asks for the new one (LocalTrack.restart), so a
 * failed reopen leaves the mic stopped — the case the watch must not give up on.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { ConnectionState } from "livekit-client";
import type { LocalParticipant, Room } from "livekit-client";
import { useSilentCaptureRestart } from "./useSilentCaptureRestart";
import { SILENT_CHECK_MS, SILENT_MAX_RESTARTS, SILENT_RETRY_GAPS_MS } from "../audio/silentCapture";
import { useMicSilenceStore } from "../stores/micSilenceStore";

/** An analyser that reads exact zeros: a dead capture. */
class ZeroAudioContext {
  state = "running";
  setSinkId() {
    return Promise.resolve();
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return { fftSize: 0, getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0) };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

class FakeMediaStream {
  readonly tracks: unknown[];
  constructor(tracks: unknown[]) {
    this.tracks = tracks;
  }
}

interface FakeCapture {
  id: string;
  label: string;
  enabled: boolean;
  muted: boolean;
  readyState: "live" | "ended";
}

let nextCapture = 0;
function liveCapture(): FakeCapture {
  nextCapture += 1;
  return { id: `capture-${nextCapture}`, label: "Galaxy Buds2 Pro", enabled: true, muted: false, readyState: "live" };
}

function fakeMic(restart: (mic: { mediaStreamTrack: FakeCapture }) => Promise<void>) {
  const mic = {
    isMuted: false,
    mediaStreamTrack: liveCapture(),
    getProcessor: () => undefined,
    restartTrack: vi.fn(() => {
      // As LiveKit does: the old capture is stopped before the new one is asked for.
      mic.mediaStreamTrack.readyState = "ended";
      return restart(mic);
    }),
  };
  return mic;
}

function renderWith(mic: ReturnType<typeof fakeMic>) {
  const room = { state: ConnectionState.Connected } as unknown as Room;
  const participant = { getTrackPublication: () => ({ track: mic }) } as unknown as LocalParticipant;
  return renderHook(() => useSilentCaptureRestart(room, participant));
}

const reopenSucceeds = async (mic: { mediaStreamTrack: FakeCapture }) => {
  mic.mediaStreamTrack = liveCapture();
};

describe("useSilentCaptureRestart", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", ZeroAudioContext);
    vi.stubGlobal("MediaStream", FakeMediaStream);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("should reopen a mic whose capture stays at exact zeros", async () => {
    const mic = fakeMic(reopenSucceeds);
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(SILENT_CHECK_MS * 4);

    expect(mic.restartTrack).toHaveBeenCalledTimes(1);
  });

  it("should leave a muted mic alone", async () => {
    const mic = fakeMic(reopenSucceeds);
    mic.isMuted = true;
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mic.restartTrack).not.toHaveBeenCalled();
  });

  it("should leave a capture the OS reports as muted alone", async () => {
    const mic = fakeMic(reopenSucceeds);
    mic.mediaStreamTrack.muted = true;
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mic.restartTrack).not.toHaveBeenCalled();
  });

  // Firefox and Safari ignore sinkId: sampling would open an output stream, on a headset too.
  it("should not run where an audio context cannot be opened without an output", async () => {
    vi.stubGlobal("AudioContext", class {
      state = "running";
    });
    const mic = fakeMic(reopenSucceeds);
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mic.restartTrack).not.toHaveBeenCalled();
  });

  it("should try again when a reopen failed and left the mic stopped", async () => {
    let attempts = 0;
    const mic = fakeMic(async (m) => {
      attempts += 1;
      if (attempts === 1) throw new DOMException("Could not start audio source", "NotReadableError");
      m.mediaStreamTrack = liveCapture();
    });
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(SILENT_CHECK_MS * 4);
    expect(mic.restartTrack).toHaveBeenCalledTimes(1);
    expect(mic.mediaStreamTrack.readyState).toBe("ended");

    await vi.advanceTimersByTimeAsync(SILENT_RETRY_GAPS_MS[0] + SILENT_CHECK_MS * 2);

    expect(mic.restartTrack).toHaveBeenCalledTimes(2);
  });

  // No endless loop: a mic that stays dead is reopened a few times, then the user is told.
  it("should stop reopening and tell the user when the mic stays silent", async () => {
    const mic = fakeMic(reopenSucceeds);
    renderWith(mic);

    await vi.advanceTimersByTimeAsync(120_000);

    expect(mic.restartTrack).toHaveBeenCalledTimes(SILENT_MAX_RESTARTS);
    expect(useMicSilenceStore.getState().isSilent).toBe(true);
  });

  it("should reopen at once when the user asks, and stop telling them", async () => {
    const mic = fakeMic(reopenSucceeds);
    renderWith(mic);
    await vi.advanceTimersByTimeAsync(120_000);

    useMicSilenceStore.getState().reconnect?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(mic.restartTrack).toHaveBeenCalledTimes(SILENT_MAX_RESTARTS + 1);
    expect(useMicSilenceStore.getState().isSilent).toBe(false);
  });

  it("should tell nothing once the call ends", async () => {
    const mic = fakeMic(reopenSucceeds);
    const { unmount } = renderWith(mic);
    await vi.advanceTimersByTimeAsync(120_000);

    unmount();

    expect(useMicSilenceStore.getState()).toMatchObject({ isSilent: false, reconnect: null });
  });
});
