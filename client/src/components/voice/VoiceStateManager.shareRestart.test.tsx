/**
 * A share-quality change restarts the share in place, run through the real VoiceStateManager and its
 * LiveKit event handlers. The room is a fake that emits what LiveKit emits: unpublishing a local
 * track fires LocalTrackUnpublished, and setScreenShareEnabled(false) also unpublishes the share's
 * audio. Before, the restart's own unpublish read as the share ending: the share stopped, its audio
 * went, a false "unpublished" stop was reported, and viewers were dropped from watching.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { RoomEvent, Track, ConnectionState } from "livekit-client";

const h = vi.hoisted(() => ({
  room: null as unknown as FakeRoom,
  reportScreenShareStop: vi.fn(),
}));

type Listener = (...args: unknown[]) => void;

class Emitter {
  private listeners = new Map<string, Set<Listener>>();
  on(event: string, fn: Listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(fn); // created on the line above
    return this;
  }
  off(event: string, fn: Listener) {
    this.listeners.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.forEach((fn) => fn(...args));
    return true;
  }
  setMaxListeners() {
    return this;
  }
}

type FakePub = { source: Track.Source; track: { mediaStreamTrack: { addEventListener: () => void } }; width?: number };

class FakeLocalParticipant extends Emitter {
  identity = "me";
  isSpeaking = false;
  isMicrophoneEnabled = false;
  pubs = new Map<Track.Source, FakePub>();
  private room: FakeRoom;
  constructor(room: FakeRoom) {
    super();
    this.room = room;
  }
  get isScreenShareEnabled() {
    return this.pubs.has(Track.Source.ScreenShare);
  }
  getTrackPublication(source: Track.Source) {
    return this.pubs.get(source);
  }
  setMicrophoneEnabled = vi.fn(async () => undefined);
  publishTrack = vi.fn(async () => undefined);
  setScreenShareEnabled = vi.fn(async (on: boolean, capture?: { resolution?: { width: number } }) => {
    if (on) {
      this.pubs.set(Track.Source.ScreenShare, pub(Track.Source.ScreenShare, capture?.resolution?.width));
      return;
    }
    // LiveKit: a screen share cannot be muted, so it is unpublished — and its audio with it.
    for (const source of [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
      const p = this.pubs.get(source);
      if (p) await this.unpublishTrack(p.track);
    }
  });
  unpublishTrack = vi.fn(async (track: FakePub["track"]) => {
    for (const [source, p] of this.pubs) {
      if (p.track !== track) continue;
      this.pubs.delete(source);
      this.room.emit(RoomEvent.LocalTrackUnpublished, p, this);
    }
  });
}

class FakeRoom extends Emitter {
  state = ConnectionState.Connected;
  remoteParticipants = new Map<string, unknown>();
  localParticipant = new FakeLocalParticipant(this);
}

function pub(source: Track.Source, width?: number): FakePub {
  return { source, width, track: { mediaStreamTrack: { addEventListener: () => {} } } };
}

vi.mock("@livekit/components-react", () => ({
  useRoomContext: () => h.room,
  useLocalParticipant: () => ({ localParticipant: h.room.localParticipant, isScreenShareEnabled: false }),
}));
vi.mock("../../hooks/usePushToTalk", () => ({ usePushToTalk: () => {} }));
vi.mock("../../hooks/useMicProcessor", () => ({
  useMicProcessor: () => ({ processorRef: { current: null }, currentKind: "none" }),
}));
vi.mock("../../hooks/useSystemAudioCapture", () => ({
  useSystemAudioCapture: () => ({ start: vi.fn(), stop: vi.fn() }),
}));
vi.mock("../../hooks/useMicHealthReport", () => ({ useMicHealthReport: () => () => {} }));
vi.mock("../../hooks/useSavedAudioDevices", () => ({ useSavedAudioDevices: () => {} }));
vi.mock("../../audio/RNNoiseProcessor", () => ({ RNNoiseProcessor: class {} }));
vi.mock("../../audio/GtcrnProcessor", () => ({ GtcrnProcessor: class {} }));
vi.mock("../../audio/VadGateProcessor", () => ({ VadGateProcessor: class {} }));
vi.mock("../../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/constants")>()),
  isElectron: () => true,
  isCapacitor: () => false,
}));
vi.mock("../../api/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/voice")>()),
  reportScreenShareStop: h.reportScreenShareStop,
}));

import VoiceStateManager from "./VoiceStateManager";
import { useVoiceStore } from "../../stores/voiceStore";

const wsSend = vi.fn();

beforeEach(() => {
  h.room = new FakeRoom();
  h.reportScreenShareStop.mockReset();
  wsSend.mockReset();
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: {
      onGameCaptureStopped: () => {},
      removeGameCaptureListeners: () => {},
      setPrePickedSource: vi.fn(async () => undefined),
      stopGameCapture: vi.fn(async () => undefined),
    },
  });
  useVoiceStore.setState({
    currentVoiceServerId: "s1",
    currentVoiceChannelId: "c1",
    voiceStates: {},
    isStreaming: false,
    isNativeCapturing: false,
    nativeCapture: null,
    screenShareAudio: false,
    screenShareQuality: "720p",
    pickedShareSourceId: null,
    watchingScreenShares: {},
    _wsSend: wsSend,
  });
});

/** A browser-engine share running at 720p, with Electron's share audio published beside it. */
async function sharing() {
  render(<VoiceStateManager />);
  act(() => useVoiceStore.setState({ isStreaming: true, pickedShareSourceId: "screen:1" }));
  const lp = h.room.localParticipant;
  await waitFor(() => expect(lp.isScreenShareEnabled).toBe(true));
  lp.pubs.set(Track.Source.ScreenShareAudio, pub(Track.Source.ScreenShareAudio));
  return lp;
}

describe("restarting a browser share at a new quality", () => {
  it("should republish the share at the new quality and keep it on", async () => {
    const lp = await sharing();

    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));

    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(1920));
    expect(useVoiceStore.getState().isStreaming).toBe(true);
  });

  it("should keep the share's audio published", async () => {
    const lp = await sharing();

    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));

    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(1920));
    expect(lp.getTrackPublication(Track.Source.ScreenShareAudio)).toBeDefined();
  });

  it("should not report the restart as the share stopping by itself", async () => {
    const lp = await sharing();

    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));

    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(1920));
    expect(h.reportScreenShareStop).not.toHaveBeenCalled();
  });
});

describe("watching a share that restarts", () => {
  function remoteShare(identity: string) {
    const publication = { source: Track.Source.ScreenShare, setSubscribed: vi.fn() };
    const participant = { identity, trackPublications: new Map() };
    return { publication, participant };
  }

  function watchingBob(isStreaming: boolean) {
    useVoiceStore.setState({
      watchingScreenShares: { bob: true },
      voiceStates: {
        c1: [{ user_id: "bob", is_streaming: isStreaming } as ReturnType<typeof useVoiceStore.getState>["voiceStates"][string][number]],
      },
    });
  }

  it("should keep watching, and take the new track, while presence says the share is on", () => {
    watchingBob(true);
    render(<VoiceStateManager />);
    const old = remoteShare("bob");
    const back = remoteShare("bob");

    act(() => {
      h.room.emit(RoomEvent.TrackUnpublished, old.publication, old.participant);
      h.room.emit(RoomEvent.TrackPublished, back.publication, back.participant);
    });

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBe(true);
    expect(back.publication.setSubscribed).toHaveBeenCalledWith(true);
  });

  it("should keep watching across a helper restart, which replaces the {id}_ss participant", () => {
    watchingBob(true);
    render(<VoiceStateManager />);
    const back = remoteShare("bob_ss");

    act(() => {
      h.room.emit(RoomEvent.ParticipantDisconnected, { identity: "bob_ss" });
      h.room.emit(RoomEvent.TrackPublished, back.publication, back.participant);
    });

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBe(true);
    expect(back.publication.setSubscribed).toHaveBeenCalledWith(true);
  });

  it("should stop watching at once when presence says the share ended", () => {
    watchingBob(false);
    render(<VoiceStateManager />);
    const old = remoteShare("bob");

    act(() => h.room.emit(RoomEvent.TrackUnpublished, old.publication, old.participant));

    expect(useVoiceStore.getState().watchingScreenShares.bob).toBeUndefined();
  });
});
