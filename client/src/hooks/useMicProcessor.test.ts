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

class FakeTrack {
  processor: FakeProcessor | undefined;
  getProcessor() {
    return this.processor;
  }
  async setProcessor(p: FakeProcessor) {
    this.processor = p;
  }
  async stopProcessor() {
    this.processor = undefined;
  }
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
    async publishMic() {
      mic = new FakeTrack();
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

  it("should forget the processor a disconnect destroyed", async () => {
    const call = fakeCall();
    const { result } = mount(call, standard);
    await call.publishMic();
    expect(result.current.processorRef.current).not.toBeNull();

    await call.disconnect();

    expect(result.current.processorRef.current).toBeNull();
  });
});
