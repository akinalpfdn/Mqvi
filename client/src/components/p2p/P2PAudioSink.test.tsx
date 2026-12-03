/** The web engine's call audio plays here, so deafening a call has to reach this element. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";

vi.mock("../../stores/p2pCallStore", async () => {
  const { create } = await import("zustand");
  return {
    useP2PCallStore: create(() => ({
      remoteStream: null as MediaStream | null,
      remoteVolume: 100,
      isDeafened: false,
    })),
  };
});

import P2PAudioSink from "./P2PAudioSink";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";

// jsdom has no MediaStream; the sink only hands it to the element.
const stream = {} as MediaStream;

beforeEach(() => {
  useP2PCallStore.setState({ remoteStream: stream, remoteVolume: 80, isDeafened: false });
});

describe("the call's audio output", () => {
  it("goes silent while deafened and returns at the volume that was set", () => {
    const { container } = render(<P2PAudioSink />);
    const audio = container.querySelector("audio") as HTMLAudioElement;
    expect(audio.volume).toBeCloseTo(0.8);

    act(() => useP2PCallStore.setState({ isDeafened: true }));
    expect(audio.volume).toBe(0);

    act(() => useP2PCallStore.setState({ isDeafened: false }));
    expect(audio.volume).toBeCloseTo(0.8);
  });
});

// A DM call plays on the speaker chosen in voice settings — the plain path and the amplified one
// above 100 % alike. Before, both always played on the system default.
describe("the call's output device", () => {
  const elementSinks: string[] = [];
  const contextSinks: string[] = [];

  class FakeAudioContext {
    createMediaStreamSource() {
      return { connect: (n: unknown) => n, disconnect: () => {} };
    }
    createGain() {
      return { gain: { value: 1 }, connect: (n: unknown) => n, disconnect: () => {} };
    }
    get destination() {
      return {};
    }
    resume = async () => {};
    close = async () => {};
    setSinkId = async (id: string) => {
      contextSinks.push(id);
    };
  }

  type SinkElement = { setSinkId?: (id: string) => Promise<void> };
  const originalAudioContext = globalThis.AudioContext;
  let originalSetSinkId: SinkElement["setSinkId"];

  beforeEach(() => {
    elementSinks.length = 0;
    contextSinks.length = 0;
    const proto = HTMLMediaElement.prototype as unknown as SinkElement;
    originalSetSinkId = proto.setSinkId;
    proto.setSinkId = async (id: string) => {
      elementSinks.push(id);
    };
    // Fake: only what the amplified path touches.
    globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
    useP2PCallStore.setState({ remoteVolume: 100 });
    useVoiceStore.setState({ outputDevice: "headset" });
  });

  afterEach(() => {
    (HTMLMediaElement.prototype as unknown as SinkElement).setSinkId = originalSetSinkId;
    globalThis.AudioContext = originalAudioContext;
  });

  it("should play the call on the chosen speaker", () => {
    render(<P2PAudioSink />);

    expect(elementSinks).toContain("headset");
  });

  it("should move to a speaker chosen during the call", () => {
    render(<P2PAudioSink />);

    act(() => useVoiceStore.setState({ outputDevice: "" }));

    expect(elementSinks[elementSinks.length - 1]).toBe("");
  });

  it("should play the amplified path on the chosen speaker too", () => {
    useP2PCallStore.setState({ remoteVolume: 150 });

    render(<P2PAudioSink />);

    expect(contextSinks).toContain("headset");
  });
});
