/**
 * The mic's denoiser and gate must be on every mic track the call publishes. LiveKit destroys the
 * processor with the track on a disconnect, and a rejoin publishes a new track; the old code
 * remembered "already applied" and left that track raw for the rest of the call.
 */
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { RoomEvent, Track } from "livekit-client";
import type { LocalParticipant, Room } from "livekit-client";
import { useMicProcessor } from "./useMicProcessor";
import type { ProcessorKind } from "../audio/micProcessorChoice";
import type { NoiseReductionMode } from "../stores/slices/voiceSettingsSlice";

class FakeProcessor {
  kind: Exclude<ProcessorKind, "none">;
  sensitivity: number;
  inputVolume: number;
  constructor(kind: Exclude<ProcessorKind, "none">, sensitivity: number, inputVolume: number) {
    this.kind = kind;
    this.sensitivity = sensitivity;
    this.inputVolume = inputVolume;
  }
  setMicSensitivity(v: number) {
    this.sensitivity = v;
  }
  setInputVolume(v: number) {
    this.inputVolume = v;
  }
}

/**
 * Follows LocalAudioTrack: set and stop share one lock, and a processor is visible through
 * getProcessor() only once its init() is done. A fake that attached at once hid the window in which
 * a settings change saw no processor and did nothing.
 */
class FakeTrack {
  processor: FakeProcessor | undefined;
  private lock: Promise<void> = Promise.resolve();
  private initGate: Promise<void> | null = null;
  getProcessor() {
    return this.processor;
  }
  setProcessor(p: FakeProcessor) {
    return this.locked(async () => {
      await (this.initGate ?? Promise.resolve());
      this.processor = p;
    });
  }
  stopProcessor() {
    return this.locked(async () => {
      this.processor = undefined;
    });
  }
  /** Keeps every init() pending until the returned function is called. */
  holdInit(): () => void {
    let release!: () => void;
    this.initGate = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      this.initGate = null;
      release();
    };
  }
  private locked(run: () => Promise<void>): Promise<void> {
    const result = this.lock.then(run);
    this.lock = result.catch(() => {});
    return result;
  }
}

/** Lets queued processor work run to the end. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** A room that emits the two events the hook listens to, and a participant holding one mic track. */
function fakeCall() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let mic: FakeTrack | undefined;
  const room = {
    on(event: string, fn: (...args: unknown[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    off(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn);
    },
  };
  const emit = (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((fn) => fn(...args));
  const participant = {
    getTrackPublication: (source: Track.Source) => (source === Track.Source.Microphone && mic ? { track: mic } : undefined),
  };
  return {
    // Fakes: the hook uses only on/off and getTrackPublication.
    room: room as unknown as Room,
    participant: participant as unknown as LocalParticipant,
    get mic() {
      return mic;
    },
    /** Publishes a new mic track, as joining or rejoining does. */
    async publishMic(prepare?: (track: FakeTrack) => void) {
      mic = new FakeTrack();
      prepare?.(mic);
      await act(async () => {
        emit(RoomEvent.LocalTrackPublished, { source: Track.Source.Microphone, track: mic });
      });
      return mic;
    },
    /** What LiveKit does on a disconnect: stops the track, destroying its processor. */
    async disconnect() {
      if (mic) mic.processor = undefined;
      mic = undefined;
      await act(async () => {
        emit(RoomEvent.Disconnected);
      });
    },
  };
}

type Settings = { mode: NoiseReductionMode; sensitivity: number; inputVolume: number };

function mount(call: ReturnType<typeof fakeCall>, initial: Settings) {
  const onFailure = vi.fn();
  const hook = renderHook((s: Settings) =>
    useMicProcessor<FakeProcessor>({
      room: call.room,
      localParticipant: call.participant,
      isReady: () => true,
      ...s,
      create: (kind, sensitivity, inputVolume) => new FakeProcessor(kind, sensitivity, inputVolume),
      kindOf: (p) => p?.kind ?? "none",
      onFailure,
    }), { initialProps: initial });
  return { ...hook, onFailure };
}

const standard: Settings = { mode: "standard", sensitivity: 50, inputVolume: 100 };

describe("useMicProcessor", () => {
  it("should process the mic track published on join", async () => {
    const call = fakeCall();
    mount(call, standard);

    const mic = await call.publishMic();

    expect(mic.processor?.kind).toBe("rnnoise");
  });

  it("should process the new mic track a rejoin publishes", async () => {
    const call = fakeCall();
    mount(call, standard);
    await call.publishMic();

    await call.disconnect();
    const afterRejoin = await call.publishMic();

    expect(afterRejoin.processor?.kind).toBe("rnnoise");
  });

  it("should apply a settings change to the processor on the current track after a rejoin", async () => {
    const call = fakeCall();
    const { rerender } = mount(call, standard);
    await call.publishMic();
    await call.disconnect();
    const afterRejoin = await call.publishMic();

    await act(async () => {
      rerender({ ...standard, sensitivity: 80, inputVolume: 150 });
    });

    expect(afterRejoin.processor?.sensitivity).toBe(80);
    expect(afterRejoin.processor?.inputVolume).toBe(150);
  });

  it("should replace the processor when the mode changes", async () => {
    const call = fakeCall();
    const { rerender } = mount(call, standard);
    const mic = await call.publishMic();

    await act(async () => {
      rerender({ ...standard, mode: "off" });
    });

    expect(mic.processor?.kind).toBe("vadgate");
  });

  it("should apply the input level with denoising off and the gate open", async () => {
    const call = fakeCall();
    const { rerender } = mount(call, { mode: "off", sensitivity: 100, inputVolume: 100 });
    const mic = await call.publishMic();
    expect(mic.processor).toBeUndefined();

    await act(async () => {
      rerender({ mode: "off", sensitivity: 100, inputVolume: 150 });
    });

    expect(mic.processor?.kind).toBe("vadgate");
    expect(mic.processor?.inputVolume).toBe(150);
  });

  it("should leave the mic unprocessed when denoising is turned off while it is still starting", async () => {
    const call = fakeCall();
    const off: Settings = { mode: "off", sensitivity: 100, inputVolume: 100 };
    const { rerender } = mount(call, off);
    const mic = await call.publishMic();
    const release = mic.holdInit();

    await act(async () => {
      rerender(standard);
    });
    await act(async () => {
      rerender(off);
    });
    release();
    await settle();

    expect(mic.processor).toBeUndefined();
  });

  it("should drop a gate still starting when the sensitivity goes back to open", async () => {
    const call = fakeCall();
    const open: Settings = { mode: "off", sensitivity: 100, inputVolume: 100 };
    const { rerender } = mount(call, open);
    const mic = await call.publishMic();
    const release = mic.holdInit();

    await act(async () => {
      rerender({ ...open, sensitivity: 80 });
    });
    await act(async () => {
      rerender(open);
    });
    release();
    await settle();

    expect(mic.processor).toBeUndefined();
  });

  it("should apply a settings change made while the joining track's processor is starting", async () => {
    const call = fakeCall();
    const { rerender } = mount(call, standard);
    let release = () => {};
    const mic = await call.publishMic((track) => {
      release = track.holdInit();
    });

    await act(async () => {
      rerender({ mode: "off", sensitivity: 100, inputVolume: 100 });
    });
    release();
    await settle();

    expect(mic.processor).toBeUndefined();
  });

  it("should forget the processor a disconnect destroyed", async () => {
    const call = fakeCall();
    const { result } = mount(call, standard);
    await call.publishMic();
    expect(result.current.processorRef.current).not.toBeNull();

    await call.disconnect();

    expect(result.current.processorRef.current).toBeNull();
  });
});
