/**
 * Runs the hook against LiveKit's real Room and LocalAudioTrack. The browser is faked underneath
 * them: the device list, `devicechange`, and getUserMedia as Chrome behaves on macOS/Electron —
 * measured with a trace on 2026-12-05, not taken from the spec: a plain (ideal) deviceId gets the OS
 * default whichever mic was asked, reported as "default" but with that mic's group; `exact` gets
 * the mic asked for, and fails when it is not listed. "default" and "communications" are listed
 * entries standing for the device that shares their group; a browser that does not list them
 * (Firefox, Safari) fails an exact request for them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { ConnectionState, LocalAudioTrack, ParticipantEvent, Room, RoomEvent, Track } from "livekit-client";
import type { LocalTrackPublication } from "livekit-client";

import { useSavedAudioDevices } from "./useSavedAudioDevices";
import { setMicrophoneEnabled } from "../audio/setMicrophoneEnabled";
import { rememberAudioDevices } from "../utils/savedAudioDevice";
import { useToastStore } from "../stores/toastStore";
import { useAudioDeviceStore } from "../stores/audioDeviceStore";

// ─── Fake browser ───

let devices: MediaDeviceInfo[] = [];
let deviceChangeListeners: Array<() => void> = [];
const getUserMedia = vi.fn();

function device(kind: MediaDeviceKind, deviceId: string, groupId = `${deviceId}-group`): MediaDeviceInfo {
  return { kind, deviceId, groupId, label: deviceId, toJSON: () => ({}) };
}

// As Chrome lists them: "default" first, sharing its group with the device behind it.
const BUILTIN = [
  device("audiooutput", "default", "speakers-group"),
  device("audiooutput", "speakers", "speakers-group"),
  device("audioinput", "default", "builtin-mic-group"),
  device("audioinput", "builtin-mic", "builtin-mic-group"),
];

/** Electron's user agent: LiveKit's device-change handling differs on Safari, which jsdom's resembles. */
const ELECTRON_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) mqvi/2.0.0 Chrome/138.0.7204.97 Electron/37.2.0 Safari/537.36";
const HEADSET = [device("audiooutput", "headset"), device("audioinput", "headset-mic")];

function plugIn(...added: MediaDeviceInfo[]) {
  devices = [...devices, ...added];
  deviceChangeListeners.forEach((fn) => fn());
}

function unplug(...ids: string[]) {
  devices = devices.filter((d) => !ids.includes(d.deviceId));
  deviceChangeListeners.forEach((fn) => fn());
}

/** The OS makes micId its default input: Chrome's "default" entry now carries that device's group. */
function makeDefaultMic(micId: string) {
  const group = devices.find((d) => d.deviceId === micId)?.groupId ?? `${micId}-group`;
  devices = devices.map((d) => (d.kind === "audioinput" && d.deviceId === "default" ? device("audioinput", "default", group) : d));
  deviceChangeListeners.forEach((fn) => fn());
}

type FakeTrack = MediaStreamTrack & { readyState: MediaStreamTrackState };

/** A capture of the physical mic micId, reported to the page as reportedId. */
function fakeMic(micId: string, constraints: MediaTrackConstraints, reportedId: string = micId): FakeTrack {
  const groupId = devices.find((d) => d.deviceId === micId)?.groupId ?? `${micId}-group`;
  const track = {
    kind: "audio",
    id: `mic-${micId}-${Math.random()}`,
    enabled: true,
    muted: false,
    readyState: "live" as MediaStreamTrackState,
    getSettings: () => ({ deviceId: reportedId, groupId }),
    getConstraints: () => constraints,
    applyConstraints: async () => {},
    stop() {
      track.readyState = "ended";
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  // Only the members LiveKit's LocalTrack touches are implemented.
  return track as unknown as FakeTrack;
}

const PSEUDO_MICS = ["default", "communications"];

/** getUserMedia as measured: exact gets the listed device (or fails); anything else gets the OS default. */
function grantMic(constraints: MediaStreamConstraints) {
  const audio = (typeof constraints.audio === "object" ? constraints.audio : {}) as MediaTrackConstraints;
  const requested = audio.deviceId;
  const inputs = devices.filter((d) => d.kind === "audioinput");
  const mics = inputs.filter((d) => !PSEUDO_MICS.includes(d.deviceId));
  const listsDefault = inputs.some((d) => d.deviceId === "default");
  const osDefaultGroup = inputs.find((d) => d.deviceId === "default")?.groupId;
  const defaultMic = mics.find((d) => d.groupId === osDefaultGroup)?.deviceId ?? mics[0]?.deviceId ?? "none";
  let track: FakeTrack;
  if (requested && typeof requested === "object" && "exact" in requested) {
    const entry = inputs.find((d) => d.deviceId === requested.exact);
    if (!entry) return Promise.reject(new DOMException("exact device not listed", "OverconstrainedError"));
    const mic = PSEUDO_MICS.includes(entry.deviceId) ? (mics.find((d) => d.groupId === entry.groupId)?.deviceId ?? "none") : entry.deviceId;
    track = fakeMic(mic, audio, entry.deviceId);
  } else {
    track = fakeMic(defaultMic, audio, listsDefault ? "default" : defaultMic);
  }
  return Promise.resolve({ getTracks: () => [track] });
}

class FakeMediaStream {
  private tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

beforeEach(() => {
  localStorage.clear();
  useToastStore.setState({ toasts: [] });
  devices = [...BUILTIN];
  deviceChangeListeners = [];
  getUserMedia.mockReset().mockImplementation(grantMic);
  vi.stubGlobal("MediaStream", FakeMediaStream);
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: ELECTRON_UA });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: () => Promise.resolve([...devices]),
      getUserMedia,
      addEventListener: (type: string, fn: () => void) => {
        if (type === "devicechange") deviceChangeListeners.push(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "devicechange") deviceChangeListeners = deviceChangeListeners.filter((l) => l !== fn);
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A LiveKit room in the state a live call has, constructed after the fake browser is in place. */
function connectedRoom(): Room {
  const room = new Room({ webAudioMix: true });
  room.state = ConnectionState.Connected;
  return room;
}

/** Publishes a real LocalAudioTrack as the room's microphone, captured from micId; `asked` is what it was opened with. */
function publishMic(room: Room, micId: string, asked: string = micId): LocalAudioTrack {
  const constraints: MediaTrackConstraints = { deviceId: asked, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const track = new LocalAudioTrack(fakeMic(micId, constraints, asked === "default" ? "default" : micId), constraints, false);
  track.source = Track.Source.Microphone;
  // The room only reads source and track from a publication here; a real one needs a server's TrackInfo.
  const publication = { source: Track.Source.Microphone, track, audioTrack: track, get isMuted() { return track.isMuted; } } as unknown as LocalTrackPublication;
  room.localParticipant.trackPublications.set("mic", publication);
  room.localParticipant.audioTrackPublications.set("mic", publication);
  return track;
}

const warnings = () => useToastStore.getState().toasts.filter((t) => t.type === "warning");

/** The physical mic a track captures, by group: a capture opened on the default is reported as "default". */
function capturedMic(track: LocalAudioTrack): string {
  const group = track.getSourceTrackSettings().groupId;
  return devices.find((d) => d.kind === "audioinput" && !PSEUDO_MICS.includes(d.deviceId) && d.groupId === group)?.deviceId ?? "unknown";
}

/** The audio constraints of every getUserMedia call so far. */
const micRequests = () => getUserMedia.mock.calls.map(([c]) => (c as MediaStreamConstraints).audio as MediaTrackConstraints);

const settle = () => new Promise((r) => setTimeout(r, 20));

// ─── Speaker ───

describe("useSavedAudioDevices — speaker", () => {
  it("should play on the saved speaker when the call starts with it plugged in", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));

    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));
  });

  // "Default" is stored as "". Choosing it mid-call left the call on the headset until a rejoin.
  it("should go back to the system default when Default is chosen mid-call", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    const { rerender } = renderHook(
      ({ out }: { out: string }) => useSavedAudioDevices(room, room.localParticipant, "", out),
      { initialProps: { out: "headset" } }
    );
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));

    rerender({ out: "" });

    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe(""));
  });

  it.each(["", "default"])("should follow the OS output (%j) even after LiveKit selects a physical fallback", async (saved) => {
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", saved));
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe(""));

    for (const event of [RoomEvent.MediaDevicesChanged, RoomEvent.Reconnected] as const) {
      await room.switchActiveDevice("audiooutput", "speakers");
      room.emit(event);
      await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe(""));
    }
  });

  // The PC flow: the app opens with the headset off, and the headset is switched on mid-call.
  it("should move to the saved speaker when it is plugged in after the call started", async () => {
    rememberAudioDevices([device("audiooutput", "headset")]);
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));
    await waitFor(() => expect(warnings()).toHaveLength(1));

    plugIn(...HEADSET);

    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));
  });

  // What LiveKit does on its own, with no hook: it starts on "default" and does not move to a
  // speaker plugged in later — getting back on the headset is this hook's job.
  it("should show LiveKit itself staying on the default output when a speaker is plugged in", async () => {
    const room = connectedRoom();
    expect(room.getActiveDevice("audiooutput")).toBe("default");

    plugIn(...HEADSET);
    await new Promise((r) => setTimeout(r, 20));

    expect(room.getActiveDevice("audiooutput")).toBe("default");
  });

  // ...and it does move off a speaker that is unplugged, which the hook leaves to it.
  it("should show LiveKit itself moving off a speaker that is unplugged", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    await room.switchActiveDevice("audiooutput", "headset");

    unplug("headset", "headset-mic");

    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("speakers"));
  });

  it("should leave LiveKit on the default output when the saved speaker is unplugged mid-call", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));

    unplug("headset", "headset-mic");

    await waitFor(() => expect(warnings()).toHaveLength(1));
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).not.toBe("headset"));
  });

  it("should come back to the saved speaker after it is unplugged and plugged in again", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));
    unplug("headset", "headset-mic");
    await waitFor(() => expect(room.getActiveDevice("audiooutput")).not.toBe("headset"));

    plugIn(...HEADSET);

    await waitFor(() => expect(room.getActiveDevice("audiooutput")).toBe("headset"));
  });

  // The bug: the PC's headset id synced to the Mac warned that it was not connected.
  it("should neither warn about nor use a speaker this machine never had", async () => {
    const room = connectedRoom();
    const switchSpy = vi.spyOn(room, "switchActiveDevice");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "pc-headset"));
    plugIn(device("audiooutput", "airplay"));

    await waitFor(() => expect(deviceChangeListeners.length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(warnings()).toHaveLength(0);
    expect(switchSpy.mock.calls.filter(([, id]) => id === "pc-headset")).toHaveLength(0);
  });

  it("should warn only once while the saved speaker stays unplugged", async () => {
    rememberAudioDevices([device("audiooutput", "headset")]);
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));
    await waitFor(() => expect(warnings()).toHaveLength(1));

    plugIn(device("audiooutput", "airplay"));
    room.emit(RoomEvent.Reconnected);
    await new Promise((r) => setTimeout(r, 20));

    expect(warnings()).toHaveLength(1);
  });

  it("should stop following device changes once the call ends", async () => {
    rememberAudioDevices([device("audiooutput", "headset")]);
    const room = connectedRoom();
    const { unmount } = renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "headset"));
    await waitFor(() => expect(warnings()).toHaveLength(1));

    unmount();
    plugIn(...HEADSET);
    await new Promise((r) => setTimeout(r, 20));

    expect(room.getActiveDevice("audiooutput")).not.toBe("headset");
  });
});

// ─── Microphone ───

describe("useSavedAudioDevices — microphone", () => {
  it("should move the call's mic to the saved one when it is plugged in after the call started", async () => {
    rememberAudioDevices([device("audioinput", "headset-mic")]);
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));

    plugIn(...HEADSET);

    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
  });

  // Asked as a preference, Chrome opened the OS default every time (measured): the chosen mic is
  // asked for exactly, with the call's processing kept.
  it("should ask for the saved mic exactly and keep the call's audio processing", async () => {
    const room = connectedRoom();
    publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));

    plugIn(...HEADSET);

    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    expect(micRequests()[0]).toMatchObject({
      deviceId: { exact: "headset-mic" }, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    });
  });

  // The user report of 2026-12-05: MacBook chosen with the Buds as the OS default, the call stayed
  // on the Buds — the MacBook was asked as a preference, and Chrome gave the default.
  it("should put the call on the chosen mic while another one is the OS default", async () => {
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("headset-mic");
    const room = connectedRoom();
    const track = publishMic(room, "headset-mic", "default");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "builtin-mic", ""));

    await waitFor(() => expect(capturedMic(track)).toBe("builtin-mic"));
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("should leave the chosen mic when a headset connecting becomes the OS default", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "builtin-mic", ""));
    await settle();

    devices = [...devices, ...HEADSET];
    makeDefaultMic("headset-mic");
    await settle();

    expect(capturedMic(track)).toBe("builtin-mic");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  // Exact would fail on unmute if the mic still named the unplugged headset: it is moved to the
  // default while muted, and opens there on unmute.
  it("should still get a mic on unmute when the saved one was unplugged while muted", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));
    plugIn(...HEADSET);
    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));

    await track.mute();
    unplug("headset", "headset-mic");
    await settle();
    (track.mediaStreamTrack as FakeTrack).readyState = "ended";
    await track.unmute();

    expect(capturedMic(track)).toBe("builtin-mic");
    expect(track.isMuted).toBe(false);
  });

  it("should leave a mic that is already on the saved device alone", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    publishMic(room, "headset-mic");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));
    plugIn(device("audiooutput", "airplay"));
    await settle();

    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("should not touch the mic for a saved mic this machine never had", async () => {
    const room = connectedRoom();
    publishMic(room, "builtin-mic");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "pc-mic", ""));
    plugIn(device("audioinput", "usb-mic"));
    await settle();

    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("should leave a mic on Default alone while the OS default stays the same", async () => {
    const room = connectedRoom();
    publishMic(room, "builtin-mic", "default");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "default", ""));
    plugIn(...HEADSET);
    await settle();

    expect(getUserMedia).not.toHaveBeenCalled();
  });

  // Muted (or push-to-talk idle): LiveKit records the change and applies it on the next unmute.
  it("should put a muted mic on the saved device when it is next unmuted", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    await track.mute();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));

    plugIn(...HEADSET);
    await settle();
    expect(getUserMedia).not.toHaveBeenCalled();
    await track.unmute();

    expect(capturedMic(track)).toBe("headset-mic");
  });

  // The Room's options are fixed when the call connects, so before this a change to "Default" left
  // the call on the mic chosen before it.
  it("should go back to the system default mic when Default is chosen mid-call", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    const track = publishMic(room, "headset-mic");

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    expect(micRequests()[0].deviceId).toEqual({ exact: "default" });
    expect(capturedMic(track)).toBe("builtin-mic");
  });

  // Joined muted, or push-to-talk not pressed yet: no mic is published, and the first unmute opens
  // the mic the Room's capture defaults name — fixed when the call connected.
  it("should open the first unmute on a mic chosen before it", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = new Room({ webAudioMix: true, audioCaptureDefaults: { deviceId: "builtin-mic" } });
    room.state = ConnectionState.Connected;

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));

    await waitFor(() => expect(room.options.audioCaptureDefaults?.deviceId).toEqual({ exact: "headset-mic" }));
  });

  it("should open the first unmute on the system default when Default is chosen before it", async () => {
    const room = new Room({ webAudioMix: true, audioCaptureDefaults: { deviceId: "headset-mic" } });
    room.state = ConnectionState.Connected;

    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    await waitFor(() => expect(room.options.audioCaptureDefaults?.deviceId).toEqual({ exact: "default" }));
  });

  // ─── Default following the OS ───

  it("should move a mic on Default to the device the OS makes the default", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    devices = [...devices, ...HEADSET];
    makeDefaultMic("headset-mic");

    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
    expect(micRequests()[0]).toMatchObject({ deviceId: { exact: "default" }, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });

  it("should move a muted mic on Default to the new default when it is next unmuted", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    await track.mute();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    devices = [...devices, ...HEADSET];
    makeDefaultMic("headset-mic");
    await settle();
    expect(getUserMedia).not.toHaveBeenCalled();
    await track.unmute();

    expect(capturedMic(track)).toBe("headset-mic");
  });

  it("does not keep reopening a working default when the listed and captured groups disagree", async () => {
    // Model a persistent mismatch without assuming a specific Windows driver.
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("alias");
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    getUserMedia.mockImplementation(({ audio }: { audio: MediaTrackConstraints }) =>
      Promise.resolve({ getTracks: () => [fakeMic("builtin-mic", audio, "default")] }));
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));
    await waitFor(() => expect(micRequests().length).toBeGreaterThan(0));
    for (let i = 0; i < 5; i++) plugIn();
    await settle();
    expect(micRequests()).toHaveLength(1);
    expect(capturedMic(track)).toBe("builtin-mic");

    getUserMedia.mockImplementation(grantMic);
    makeDefaultMic("headset-mic");
    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
    expect(micRequests()).toHaveLength(2);
  });

  // Each restart of the mic is heard; a headset's arrival fires devicechange several times.
  it("should move the mic once for a burst of device changes", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    devices = [...devices, ...HEADSET];
    makeDefaultMic("headset-mic");
    deviceChangeListeners.forEach((fn) => fn());
    deviceChangeListeners.forEach((fn) => fn());

    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("should move a mic on Default back to the built-in one when the headset is unplugged", async () => {
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("headset-mic");
    const room = connectedRoom();
    const track = publishMic(room, "headset-mic", "default");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    unplug("headset", "headset-mic");
    makeDefaultMic("builtin-mic");

    await waitFor(() => expect(capturedMic(track)).toBe("builtin-mic"));
  });

  // With a processor attached LiveKit's mediaStreamTrack is the processor's output, which names no
  // device; the raw capture is read instead.
  it("should move a mic on Default to the new default with a processor attached", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    // livekit-client 2.26 listens on the processed track (observeProcessedTrack).
    const processedTrack = { getSettings: () => ({}), addEventListener() {}, removeEventListener() {} } as unknown as MediaStreamTrack;
    // The processor's output: LiveKit returns it as mediaStreamTrack while a processor is attached.
    // Ours expose the capture they process as captureTrack; LiveKit restarts them on every new one.
    const processor = {
      processedTrack,
      captureTrack: track.mediaStreamTrack,
      restart: async (opts: { track: MediaStreamTrack }) => {
        processor.captureTrack = opts.track;
      },
    };
    (track as unknown as { processor: typeof processor }).processor = processor;
    expect(track.mediaStreamTrack).toBe(processedTrack);
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    devices = [...devices, ...HEADSET];
    makeDefaultMic("headset-mic");

    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    expect(micRequests()[0].deviceId).toEqual({ exact: "default" });
    await settle();
  });

  // ─── LiveKit's fall back to the default ───
  // When a mic's capture ends LiveKit reopens it on the default, whatever was chosen. 2.17 did it with
  // restartTrack({ deviceId: "default" }), dropping the processing (measured 2026-12-05); 2.26 uses
  // setDeviceId({ exact: "default" }), which keeps the constraints (LocalParticipant.restartOnDefaultAudioDevice).

  /** What livekit-client 2.26's LocalParticipant.handleTrackEnded does with an unmuted mic in Chrome. */
  async function liveKitFallsBackToDefault(track: LocalAudioTrack) {
    await track.setDeviceId({ exact: "default" });
  }

  it("should put the chosen mic back, with its processing, when LiveKit reopens it on the default", async () => {
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("headset-mic");
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "builtin-mic", ""));
    await settle();

    await liveKitFallsBackToDefault(track);

    await waitFor(() => expect(capturedMic(track)).toBe("builtin-mic"));
    expect(micRequests().at(-1)).toMatchObject({ deviceId: { exact: "builtin-mic" }, echoCancellation: true, noiseSuppression: true });
  });

  it("should leave a mic on Default alone when LiveKit reopens it there, its processing kept", async () => {
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));
    await settle();

    await liveKitFallsBackToDefault(track);
    await settle();

    // LiveKit's own reopen only (the published mic was not opened through getUserMedia): nothing
    // restarted the mic again on top of it.
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(micRequests()[0]).toMatchObject({ deviceId: { exact: "default" }, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });

  it("should leave the mic on the default when the chosen one is gone", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    const track = publishMic(room, "headset-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));
    await settle();

    unplug("headset", "headset-mic");
    await liveKitFallsBackToDefault(track);
    await settle();

    expect(capturedMic(track)).toBe("builtin-mic");
    expect(micRequests().map((a) => JSON.stringify(a.deviceId))).not.toContain(JSON.stringify({ exact: "headset-mic" }));
  });

  // The chosen mic keeps ending: putting it back forever would restart the mic in a loop, each
  // restart heard by the room.
  it("should stop putting the chosen mic back when it keeps being reopened on the default", async () => {
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("headset-mic");
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "builtin-mic", ""));
    await settle();

    for (let i = 0; i < 6; i++) {
      await liveKitFallsBackToDefault(track);
      await waitFor(() => expect(capturedMic(track)).toBe(i < 3 ? "builtin-mic" : "headset-mic"));
    }

    expect(micRequests().filter((a) => JSON.stringify(a.deviceId) === JSON.stringify({ exact: "builtin-mic" }))).toHaveLength(3);
  });

  it("should leave the mic on the default, processing kept, once it stops putting the chosen mic back", async () => {
    devices = [...BUILTIN, ...HEADSET];
    makeDefaultMic("headset-mic");
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "builtin-mic", ""));
    await settle();
    for (let i = 0; i < 3; i++) {
      await liveKitFallsBackToDefault(track);
      await waitFor(() => expect(capturedMic(track)).toBe("builtin-mic"));
    }

    const before = getUserMedia.mock.calls.length;
    await liveKitFallsBackToDefault(track);
    await settle();

    expect(capturedMic(track)).toBe("headset-mic");
    expect(getUserMedia.mock.calls.length).toBe(before + 1);
    expect(micRequests().at(-1)).toMatchObject({ deviceId: { exact: "default" }, echoCancellation: true, noiseSuppression: true });
  });

  // ─── Browsers that list no "default" (Firefox, Safari) ───

  describe("in a browser that lists no default mic", () => {
    const FIREFOX = [device("audiooutput", "speakers"), device("audioinput", "builtin-mic"), device("audioinput", "headset-mic")];

    it("should not name a default device for the first unmute", async () => {
      devices = [...FIREFOX];
      const room = new Room({ webAudioMix: true, audioCaptureDefaults: { deviceId: "headset-mic" } });
      room.state = ConnectionState.Connected;

      renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

      await waitFor(() => expect(room.options.audioCaptureDefaults?.deviceId).toBe("default"));
    });

    it("should move the mic to the OS default when Default is chosen mid-call", async () => {
      devices = [...FIREFOX];
      const room = connectedRoom();
      const track = publishMic(room, "headset-mic");
      renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

      await waitFor(() => expect(capturedMic(track)).toBe("builtin-mic"));
      expect(track.mediaStreamTrack.readyState).toBe("live");
      expect(micRequests().map((a) => JSON.stringify(a.deviceId))).not.toContain(JSON.stringify({ exact: "default" }));
    });
  });

  // ─── Windows' communications device ───

  it("should keep a mic chosen as the communications device on it, not on the default", async () => {
    devices = [
      device("audioinput", "default", "builtin-mic-group"),
      device("audioinput", "communications", "headset-mic-group"),
      device("audioinput", "builtin-mic", "builtin-mic-group"),
      device("audioinput", "headset-mic", "headset-mic-group"),
    ];
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic", "default");
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "communications", ""));

    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
    await settle();
    expect(capturedMic(track)).toBe("headset-mic");
    expect(micRequests().at(-1)?.deviceId).toEqual({ exact: "communications" });
  });

  // ─── A switch that fails ───
  // LiveKit stops the old capture before it asks for the new one: a failed switch left the mic
  // stopped, published, and silent for the rest of the call.

  it("recovers a missing publication on device change only when the mic is wanted", async () => {
    const room = connectedRoom();
    const open = vi.spyOn(room.localParticipant, "setMicrophoneEnabled").mockResolvedValue(undefined);
    let wanted = false;
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", "", () => wanted));
    await settle();
    expect(open).not.toHaveBeenCalled();
    wanted = true;
    open.mockImplementation(async () => {
      publishMic(room, "builtin-mic", "default");
      return room.localParticipant.getTrackPublication(Track.Source.Microphone);
    });
    plugIn(...HEADSET);
    await waitFor(() => expect(room.localParticipant.isMicrophoneEnabled).toBe(true));
    expect(open).toHaveBeenCalledWith(true);
  });

  it.each(["default", "headset-mic"])("corrects a late publication on the wrong mic (asked for %s)", async (asked) => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));
    await settle();
    const track = publishMic(room, "builtin-mic", asked);
    room.localParticipant.emit(ParticipantEvent.LocalTrackPublished, room.localParticipant.getTrackPublication(Track.Source.Microphone)!);
    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
  });

  it("keeps the first working capture after an exact open failed until the device changes", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    const local = room.localParticipant;
    renderHook(() => useSavedAudioDevices(room, local, "headset-mic", ""));
    await waitFor(() => expect(room.options.audioCaptureDefaults?.deviceId).toEqual({ exact: "headset-mic" }));
    vi.spyOn(local, "setMicrophoneEnabled")
      .mockRejectedValueOnce(new DOMException("busy", "NotReadableError"))
      .mockImplementationOnce(async () => {
        publishMic(room, "builtin-mic", "default");
        const pub = local.getTrackPublication(Track.Source.Microphone);
        if (!pub) throw new Error("Missing microphone");
        local.emit(ParticipantEvent.LocalTrackPublished, pub);
        return pub;
      });
    await setMicrophoneEnabled(room, local, true);
    await settle();
    expect(micRequests()).toHaveLength(0);
    expect(local.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack.readyState).toBe("live");
    plugIn();
    await waitFor(() => expect(micRequests()).toHaveLength(1));
    expect(micRequests()[0].deviceId).toEqual({ exact: "headset-mic" });
  });

  it("keeps the working fallback until a device event after a failed switch", async () => {
    devices = [...BUILTIN, ...HEADSET];
    const room = connectedRoom();
    const track = publishMic(room, "builtin-mic");
    getUserMedia.mockImplementationOnce(() => Promise.reject(new DOMException("Could not start audio source", "NotReadableError")));
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "headset-mic", ""));

    await waitFor(() => expect(micRequests().length).toBeGreaterThanOrEqual(2));
    await settle();
    expect(micRequests()).toHaveLength(2);
    expect(capturedMic(track)).toBe("builtin-mic");
    plugIn();
    await waitFor(() => expect(capturedMic(track)).toBe("headset-mic"));
    expect(track.mediaStreamTrack.readyState).toBe("live");
    expect(micRequests()[1]).toMatchObject({ deviceId: "default", echoCancellation: true });
  });

  // ─── Device names ───

  it("should list the devices again when the mic is first published and their names were hidden", async () => {
    useAudioDeviceStore.setState({ devices: [{ kind: "audioinput", deviceId: "", label: "" }] });
    const room = connectedRoom();
    room.state = ConnectionState.Connecting;
    renderHook(() => useSavedAudioDevices(room, room.localParticipant, "", ""));

    publishMic(room, "builtin-mic");
    room.localParticipant.emit(ParticipantEvent.LocalTrackPublished, room.localParticipant.getTrackPublication(Track.Source.Microphone)!);

    await waitFor(() => expect(useAudioDeviceStore.getState().devices.every((d) => d.label)).toBe(true));
  });
});
