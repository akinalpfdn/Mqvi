/**
 * LiveKit rebuilds a mic processor on every new capture track — a device change, a mic that ended, an
 * unmute after either — by calling restart({ kind, track, element }), with no audioContext whatever
 * its types say. Each processor tore its graph down and rebuilt it on undefined: the rebuild threw,
 * and the mic stayed silent until the user left voice (2026-12-05: a Bluetooth headset, noise
 * reduction on).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { AudioProcessorOptions } from "livekit-client";
import { Track } from "livekit-client";

vi.mock("@sapphi-red/web-noise-suppressor", () => {
  class FakeEngineNode {
    connect() {}
    disconnect() {}
    destroy() {}
  }
  return {
    RnnoiseWorkletNode: FakeEngineNode,
    GtcrnWorkletNode: FakeEngineNode,
    loadRnnoise: async () => new ArrayBuffer(8),
    loadGtcrn: async () => new ArrayBuffer(8),
  };
});

import { RNNoiseProcessor } from "./RNNoiseProcessor";
import { GtcrnProcessor } from "./GtcrnProcessor";
import { VadGateProcessor } from "./VadGateProcessor";

class FakeMediaStream {
  private readonly tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
  getTracks() {
    return this.tracks;
  }
}

class FakeWorkletNode {
  port = { postMessage: () => {} };
  connect() {}
  disconnect() {}
}

const node = () => ({ connect() {}, disconnect() {}, channelCount: 1, channelCountMode: "", channelInterpretation: "" });

/** The parts of an AudioContext the processors build their graph from. */
function fakeContext() {
  const sources: MediaStream[] = [];
  const ctx = {
    sampleRate: 48000,
    audioWorklet: { addModule: vi.fn(async () => {}) },
    createMediaStreamSource(stream: MediaStream) {
      sources.push(stream);
      return { ...node(), mediaStream: stream, context: ctx };
    },
    createGain: () => ({ ...node(), gain: { value: 1 } }),
    createMediaStreamDestination: () => {
      const out = { id: `processed-${Math.random()}` } as unknown as MediaStreamTrack;
      return { ...node(), stream: new FakeMediaStream([out]) };
    },
  };
  return { ctx: ctx as unknown as AudioContext, sources };
}

const mic = (id: string) => ({ id, kind: "audio" }) as unknown as MediaStreamTrack;

beforeEach(() => {
  vi.stubGlobal("MediaStream", FakeMediaStream);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
});

describe.each([
  ["RNNoise", () => new RNNoiseProcessor()],
  ["GTCRN", () => new GtcrnProcessor()],
  ["the sensitivity gate", () => new VadGateProcessor()],
])("%s, restarted by LiveKit on a new capture track", (_name, create) => {
  it("should rebuild on the context it was built on, from the new track", async () => {
    const { ctx, sources } = fakeContext();
    const processor = create();
    await processor.init({ kind: Track.Kind.Audio, track: mic("builtin"), audioContext: ctx });
    const before = processor.processedTrack;

    // Exactly what LiveKit's setMediaStreamTrack passes.
    await processor.restart({ kind: Track.Kind.Audio, track: mic("headset") } as AudioProcessorOptions);

    expect(processor.processedTrack).toBeDefined();
    expect(processor.processedTrack).not.toBe(before);
    expect(sources.at(-1)?.getAudioTracks()[0]).toEqual(mic("headset"));
  });
});
