/**
 * A share-quality change restarts the share in place, run through the real VoiceStateManager and its
 * LiveKit event handlers. The room is a fake that emits what LiveKit emits: unpublishing a local
 * track fires LocalTrackUnpublished, and setScreenShareEnabled(false) also unpublishes the share's
 * audio, and useLocalParticipant's isScreenShareEnabled follows the publications as LiveKit's does.
 * Before, the restart's own unpublish read as the share ending: the share stopped, its audio went, a
 * false "unpublished" stop was reported, and presence told the server the share was off, which
 * dropped every viewer.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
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
  permissions = { canPublish: true, canPublishSources: [] as number[] };
  pubs = new Map<Track.Source, FakePub>();
  /** useLocalParticipant's subscription: it re-renders on LocalTrackPublished/Unpublished. */
  onShareChange: (() => void) | null = null;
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
  setMicrophoneEnabled = vi.fn(async (on: boolean) => { this.isMicrophoneEnabled = on; });
  picker = Promise.resolve();
  publishReply = Promise.resolve();
  video = {
    source: Track.Source.ScreenShare, stop: vi.fn(),
    mediaStreamTrack: {
      addEventListener: vi.fn(),
      applyConstraints: vi.fn(async (constraints: MediaTrackConstraints) => {
        const width = constraints.width;
        if (typeof width === "object") this.width = width.ideal;
      }),
    },
  };
  width?: number;
  createScreenTracks = vi.fn(async (capture: { resolution: { width: number } }) => {
    this.width = capture.resolution.width;
    await this.picker;
    return [this.video];
  });
  publishTrack = vi.fn(async (track: typeof this.video, options?: { screenShareEncoding: { maxBitrate: number } }) => {
    if (track !== this.video) return;
    this.bitrate = options?.screenShareEncoding.maxBitrate;
    await this.publishReply;
    const published = { track, source: track.source, width: this.width };
    this.pubs.set(track.source, published);
    this.onShareChange?.();
    return published;
  });
  bitrate?: number;
  setScreenShareEnabled = vi.fn(async (on: boolean, capture?: { resolution?: { width: number } }) => {
    if (on) {
      await this.picker;
      // getDisplayMedia takes a moment; React renders in between, as it does for real.
      await new Promise((resolve) => setTimeout(resolve, 20));
      this.pubs.set(Track.Source.ScreenShare, pub(Track.Source.ScreenShare, capture?.resolution?.width));
      this.onShareChange?.();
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
      this.onShareChange?.();
    }
  });
}

class FakeRoom extends Emitter {
  options = { audioCaptureDefaults: {} };
  switchActiveDevice = vi.fn(async () => true);
  state = ConnectionState.Connected;
  remoteParticipants = new Map<string, unknown>();
  localParticipant = new FakeLocalParticipant(this);
}

function pub(source: Track.Source, width?: number): FakePub {
  return { source, width, track: { mediaStreamTrack: { addEventListener: () => {} } } };
}

vi.mock("@livekit/components-react", async () => {
  const React = await import("react");
  return {
    useRoomContext: () => h.room,
    useLocalParticipant: () => {
      const lp = h.room.localParticipant;
      const [isScreenShareEnabled, setEnabled] = React.useState(lp.isScreenShareEnabled);
      React.useEffect(() => {
        lp.onShareChange = () => setEnabled(lp.isScreenShareEnabled);
        return () => {
          lp.onShareChange = null;
        };
      }, [lp]);
      return { localParticipant: lp, isScreenShareEnabled };
    },
  };
});
vi.mock("../../hooks/useSystemAudioCapture", () => ({
  useSystemAudioCapture: () => ({ start: vi.fn(), stop: vi.fn() }),
}));
vi.mock("../../hooks/useMicHealthReport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useMicHealthReport")>()),
  useMicHealthReport: () => () => {},
}));
vi.mock("../../stores/audioDeviceStore", () => ({
  useAudioDeviceStore: { getState: () => ({ refresh: vi.fn(), devices: [] }) },
}));
vi.mock("../../audio/RNNoiseProcessor", () => ({ RNNoiseProcessor: class { setMicSensitivity() {} setInputVolume() {} } }));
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
  vi.stubGlobal("navigator", Object.assign(new EventTarget(), {
    mediaDevices: Object.assign(new EventTarget(), { enumerateDevices: async () => [
      { kind: "audioinput", deviceId: "usb", groupId: "usb", label: "USB mic" },
      { kind: "audiooutput", deviceId: "speaker", groupId: "speaker", label: "Speaker" },
    ] }),
  }));
  h.room = new FakeRoom();
  h.reportScreenShareStop.mockReset();
  wsSend.mockReset();
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: {
      removePTTListeners: vi.fn(), onPTTGlobalDown: vi.fn(), onPTTGlobalUp: vi.fn(),
      registerPTTShortcut: vi.fn(), unregisterPTTShortcut: vi.fn(),
      onGameCaptureStopped: () => {},
      removeGameCaptureListeners: () => {},
      setPrePickedSource: vi.fn(async () => undefined),
      stopGameCapture: vi.fn(async () => undefined),
    },
  });
  useVoiceStore.setState({
    voiceTarget: { kind: "channel", channelId: "c1", serverId: "s1" },
    isMuted: false, isServerMuted: false, isDeafened: false, inputMode: "voice_activity", inputDevice: "", outputDevice: "",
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

describe("Electron source picker", () => {
  function openPicker() {
    const lp = h.room.localParticipant;
    let select!: () => void;
    lp.picker = new Promise<void>((resolve) => { select = resolve; });
    const view = render(<VoiceStateManager />);
    act(() => useVoiceStore.setState({ isStreaming: true }));
    return { lp, select, view };
  }

  it.each([
    ["720p", "1080p", 1920, 3_000_000],
    ["1080p", "720p", 1280, 1_500_000],
  ] as const)("publishes the first track at the picker quality (%s to %s)", async (initial, picked, width, bitrate) => {
    useVoiceStore.setState({ screenShareQuality: initial });
    const { lp, select } = openPicker();
    act(() => useVoiceStore.setState({ screenShareQuality: picked }));
    act(() => useVoiceStore.setState({ pickedShareSourceId: "screen:1" }));
    await act(async () => select());
    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(width));
    expect(lp.bitrate).toBe(bitrate);
    expect(lp.publishTrack).toHaveBeenCalledTimes(1);
    expect(lp.unpublishTrack).not.toHaveBeenCalled();
  });

  it("discards capture if the room went away during selection", async () => {
    const { lp, select, view } = openPicker();
    view.unmount();
    await act(async () => select());
    expect(lp.video.stop).toHaveBeenCalledOnce();
    expect(lp.publishTrack).not.toHaveBeenCalled();
  });

  it.each(["1080p", "720p"] as const)("honors the final %s choice while LiveKit confirms the first publication", async (final) => {
    const { lp, select } = openPicker();
    let finish!: () => void;
    lp.publishReply = new Promise<void>((resolve) => { finish = resolve; });
    act(() => useVoiceStore.setState({ pickedShareSourceId: "screen:1" }));
    await act(async () => select());
    expect(lp.publishTrack).toHaveBeenCalledOnce();
    const audio = pub(Track.Source.ScreenShareAudio);
    lp.pubs.set(Track.Source.ScreenShareAudio, audio);
    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));
    act(() => useVoiceStore.setState({ screenShareQuality: "720p" }));
    await act(async () => useVoiceStore.setState({ screenShareQuality: final }));
    expect(lp.isScreenShareEnabled).toBe(false);
    expect(lp.unpublishTrack).not.toHaveBeenCalled();
    await act(async () => finish());
    const changed = final === "1080p";
    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(changed ? 1920 : 1280));
    expect(lp.unpublishTrack).toHaveBeenCalledTimes(changed ? 1 : 0);
    expect(window.electronAPI?.setPrePickedSource).toHaveBeenCalledTimes(changed ? 1 : 0);
    expect(lp.getTrackPublication(Track.Source.ScreenShareAudio)).toBe(audio);
  });

  it("does not restart a stopped share when an old publication finally arrives", async () => {
    const { lp, select } = openPicker();
    let finish!: () => void;
    lp.publishReply = new Promise<void>((resolve) => { finish = resolve; });
    act(() => useVoiceStore.setState({ pickedShareSourceId: "screen:1" }));
    await act(async () => select());
    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));
    act(() => useVoiceStore.getState().setStreaming(false));
    await act(async () => finish());
    expect(lp.isScreenShareEnabled).toBe(false);
    expect(window.electronAPI?.setPrePickedSource).not.toHaveBeenCalled();
  });

  it("allows switching back to the previous quality after a helper takes the picker choice", async () => {
    const lp = h.room.localParticipant;
    let decline!: () => void;
    lp.picker = new Promise<void>((_, reject) => { decline = () => reject(new Error("helper selected")); });
    const original = useVoiceStore.getState().startNativeCapture;
    const startNativeCapture = vi.fn<typeof original>().mockResolvedValue({ ok: true });
    useVoiceStore.setState({ startNativeCapture });
    try {
      render(<VoiceStateManager />);
      act(() => useVoiceStore.getState().setStreaming(true));
      act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));
      act(() => useVoiceStore.setState({ pickedShareSourceId: "screen:1", isNativeCapturing: true,
        nativeCapture: { engine: "smooth", startedAt: Date.now() } }));
      await act(async () => decline());
      expect(lp.publishTrack).not.toHaveBeenCalled();
      expect(window.electronAPI?.stopGameCapture).not.toHaveBeenCalled();
      await act(async () => useVoiceStore.setState({ screenShareQuality: "720p" }));
      expect(startNativeCapture).toHaveBeenCalledWith("screen:1", "smooth");
    } finally {
      useVoiceStore.setState({ startNativeCapture: original });
    }
  });

  it("does not open a second picker for an audio change or publish a failed constraint change", async () => {
    const { lp, select } = openPicker();
    const error = new Error("failed to resize");
    lp.video.mediaStreamTrack.applyConstraints.mockRejectedValueOnce(error);
    act(() => useVoiceStore.setState({ screenShareAudio: true, screenShareQuality: "1080p" }));
    act(() => useVoiceStore.setState({ pickedShareSourceId: "screen:1", screenShareAudio: false }));
    await act(async () => select());
    expect(lp.createScreenTracks).toHaveBeenCalledOnce();
    expect(lp.publishTrack).not.toHaveBeenCalled();
    expect(lp.video.stop).toHaveBeenCalledOnce();
    expect(useVoiceStore.getState().isStreaming).toBe(false);
  });

  it("stops the captured video immediately if publication is still pending at exit", async () => {
    const { lp, select, view } = openPicker();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    lp.publishTrack.mockImplementationOnce(async (track) => {
      await pending;
      const publication = { track, source: track.source, width: lp.width };
      lp.pubs.set(track.source, publication);
      return publication;
    });
    await act(async () => select());
    view.unmount();
    expect(lp.video.stop).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(lp.isScreenShareEnabled).toBe(false);
  });
});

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

  // The server clears a share's viewers when presence says it stopped.
  it("should never tell the server the share stopped while it restarts", async () => {
    const lp = await sharing();
    await waitFor(() =>
      expect(wsSend).toHaveBeenCalledWith("voice_state_update_request", expect.objectContaining({ is_streaming: true }))
    );

    act(() => useVoiceStore.setState({ screenShareQuality: "1080p" }));

    await waitFor(() => expect(lp.getTrackPublication(Track.Source.ScreenShare)?.width).toBe(1920));
    expect(wsSend).not.toHaveBeenCalledWith(
      "voice_state_update_request",
      expect.objectContaining({ is_streaming: false })
    );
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

  // LiveKit unpublishes a leaving participant's tracks before it says the participant left.
  it("should keep watching across a helper restart, which replaces the {id}_ss participant", () => {
    watchingBob(true);
    render(<VoiceStateManager />);
    const old = remoteShare("bob_ss");
    const back = remoteShare("bob_ss");

    act(() => {
      h.room.emit(RoomEvent.TrackUnpublished, old.publication, old.participant);
      h.room.emit(RoomEvent.ParticipantDisconnected, old.participant);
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

  // A helper share runs under bob_ss; bob's own participant dropping says nothing about it.
  describe("with fake timers", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("should keep watching a helper share when the streamer's own participant drops", () => {
      watchingBob(true);
      render(<VoiceStateManager />);

      act(() => {
        h.room.emit(RoomEvent.ParticipantDisconnected, { identity: "bob", trackPublications: new Map() });
        vi.advanceTimersByTime(20_000);
      });

      expect(useVoiceStore.getState().watchingScreenShares.bob).toBe(true);
    });
  });
});


afterEach(() => vi.unstubAllGlobals());

it.each([true, false])("restores once when server unmute arrives first (%s)", async (pageFirst) => {
  const local = h.room.localParticipant;
  const denied = { canPublish: true, canPublishSources: [3] };
  local.permissions = denied;
  useVoiceStore.setState({ isServerMuted: true });
  render(<VoiceStateManager />);
  const unmute = () => act(() => { useVoiceStore.setState({ isServerMuted: false }); });
  const grant = () => act(() => {
    local.permissions = { canPublish: true, canPublishSources: [] };
    h.room.emit(RoomEvent.ParticipantPermissionsChanged, denied, local);
  });
  if (pageFirst) unmute(); else grant();
  expect(local.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
  if (pageFirst) grant(); else unmute();
  await waitFor(() => expect(local.isMicrophoneEnabled).toBe(true));
  expect(local.setMicrophoneEnabled.mock.calls.filter(([on]) => on)).toHaveLength(1);
});

describe("the same media manager in a direct call", () => {
  beforeEach(() => {
    useVoiceStore.setState({
      voiceTarget: { kind: "call", callId: "dm" }, currentVoiceChannelId: null, currentVoiceServerId: null,
    });
  });

  it("holds the microphone closed until the PTT key is pressed and releases on key up", () => {
    useVoiceStore.setState({ inputMode: "push_to_talk", pttKey: "KeyV" });
    render(<VoiceStateManager />);
    const mic = h.room.localParticipant.setMicrophoneEnabled;
    expect(mic).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(document, { code: "KeyV" });
    expect(mic).toHaveBeenLastCalledWith(true);
    fireEvent.keyUp(document, { code: "KeyV" });
    expect(mic).toHaveBeenLastCalledWith(false);
  });

  it("applies RNNoise to the new publication and removes it when disabled", async () => {
    const { RNNoiseProcessor } = await import("../../audio/RNNoiseProcessor");
    useVoiceStore.setState({ noiseReductionMode: "standard", micSensitivity: 100, inputVolume: 100 });
    render(<VoiceStateManager />);
    const mic = pub(Track.Source.Microphone);
    let live: unknown;
    const stopProcessor = vi.fn(async () => { live = null; });
    Object.assign(mic.track, {
      constraints: {}, getProcessor: () => live, setProcessor: async (processor: unknown) => { live = processor; }, stopProcessor,
    });
    h.room.localParticipant.pubs.set(mic.source, mic);
    act(() => { h.room.emit(RoomEvent.LocalTrackPublished, mic); });
    await waitFor(() => expect(live).toBeInstanceOf(RNNoiseProcessor));
    act(() => useVoiceStore.setState({ noiseReductionMode: "off" }));
    await waitFor(() => expect(stopProcessor).toHaveBeenCalled());
  });

  it("switches input and output in the same room", async () => {
    render(<VoiceStateManager />);
    act(() => useVoiceStore.setState({ inputDevice: "usb", outputDevice: "speaker" }));
    await waitFor(() => expect(h.room.switchActiveDevice).toHaveBeenCalledWith("audioinput", "usb", true));
    expect(h.room.switchActiveDevice).toHaveBeenCalledWith("audiooutput", "speaker");
  });

  it("subscribes to share audio and video on demand without channel signalling", () => {
    const tracks = [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]
      .map((source) => ({ source, setSubscribed: vi.fn() }));
    const peer = { identity: "peer", trackPublications: new Map(tracks.map((track) => [track.source, track])),
      setVolume: vi.fn() };
    h.room.remoteParticipants.set(peer.identity, peer);
    render(<VoiceStateManager />);
    for (const track of tracks) expect(track.setSubscribed).toHaveBeenLastCalledWith(false);
    act(() => useVoiceStore.getState().toggleWatchScreenShare("peer"));
    for (const track of tracks) expect(track.setSubscribed).toHaveBeenLastCalledWith(true);
    act(() => useVoiceStore.getState().toggleWatchScreenShare("peer"));
    for (const track of tracks) expect(track.setSubscribed).toHaveBeenLastCalledWith(false);
    expect(wsSend).not.toHaveBeenCalled();
  });
});
