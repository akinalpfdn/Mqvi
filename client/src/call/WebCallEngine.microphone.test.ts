/**
 * A DM call captures from the microphone chosen in voice settings, and survives that microphone
 * being unplugged: before, every call used the system default, and an unplugged mic left the call
 * running silent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { fetchIceServers } = vi.hoisted(() => ({ fetchIceServers: vi.fn() }));
vi.mock("../api/calls", () => ({ fetchIceServers, fetchIceServersForRecovery: vi.fn() }));
// Channel voice letting go of the mic before the call opens its own (the Android app's native voice).
const voiceRelease = vi.hoisted(() => ({ promise: Promise.resolve() as Promise<void> }));
vi.mock("./voiceRelease", () => ({ waitForVoiceRelease: () => voiceRelease.promise }));

import { WebCallEngine } from "./WebCallEngine";
import type { CallEngineEvents } from "./CallMediaEngine";

type FakeTrack = {
  kind: string;
  label: string;
  enabled: boolean;
  readyState: "live" | "ended";
  getSettings: () => { groupId: string };
  stop: () => void;
  end: () => void;
  addEventListener: (type: string, fn: () => void) => void;
  removeEventListener: (type: string, fn: () => void) => void;
};

function track(kind: string, label: string, groupId = "none"): FakeTrack {
  const listeners = new Set<() => void>();
  const t: FakeTrack = {
    kind,
    label,
    enabled: true,
    readyState: "live",
    getSettings: () => ({ groupId }),
    stop: vi.fn(() => {
      t.readyState = "ended";
    }),
    end: () => listeners.forEach((fn) => fn()),
    addEventListener: (type, fn) => {
      if (type === "ended") listeners.add(fn);
    },
    removeEventListener: (type, fn) => {
      if (type === "ended") listeners.delete(fn);
    },
  };
  return t;
}

function stream(tracks: FakeTrack[]) {
  const list = [...tracks];
  return {
    getTracks: () => [...list],
    getAudioTracks: () => list.filter((t) => t.kind === "audio"),
    getVideoTracks: () => list.filter((t) => t.kind === "video"),
    addTrack: (t: FakeTrack) => list.push(t),
    removeTrack: (t: FakeTrack) => list.splice(list.indexOf(t), 1),
  };
}

let audioSender: { track: FakeTrack | null; replaceTrack: ReturnType<typeof vi.fn> };
const getUserMedia = vi.fn();
type ListedMic = { deviceId: string; groupId: string };
const listed = (deviceId: string, groupId = `${deviceId}-group`): ListedMic => ({ deviceId, groupId });
/** As Chrome lists them: "default" shares its group with the device behind it. */
let listedMics: ListedMic[] = [];
let receivedLevel: number | null = null;
let sentLevel: number | null = null;
let deviceChangeListeners: Array<() => void> = [];
let chosenMic = "";

function plugIn(...mics: ListedMic[]) {
  listedMics = [...listedMics, ...mics];
  deviceChangeListeners.forEach((fn) => fn());
}

function unplug(deviceId: string) {
  listedMics = listedMics.filter((d) => d.deviceId !== deviceId);
}

/** The OS makes deviceId its default input. */
function makeDefault(deviceId: string) {
  const group = listedMics.find((d) => d.deviceId === deviceId)!.groupId;
  listedMics = listedMics.map((d) => (d.deviceId === "default" ? listed("default", group) : d));
  deviceChangeListeners.forEach((fn) => fn());
}

/** The group of the device a capture is on. */
const capturedGroup = () => audioSender.track?.getSettings().groupId;
const originalPC = globalThis.RTCPeerConnection;

function events() {
  return {
    onLocalDescription: vi.fn(),
    onIceCandidate: vi.fn(),
    onRemoteStream: vi.fn(),
    onLocalStream: vi.fn(),
    onRemoteVideo: vi.fn(),
    onLocalVideo: vi.fn(),
    onIceRestartNeeded: vi.fn(),
    onScreenShareEnded: vi.fn(),
    onConnectionLost: vi.fn(),
    onPeerHungUp: vi.fn(),
    onMicrophoneLost: vi.fn(),
  } satisfies CallEngineEvents;
}

beforeEach(() => {
  fetchIceServers.mockReset().mockResolvedValue([]);
  voiceRelease.promise = Promise.resolve();
  listedMics = [listed("default", "builtin-group"), listed("builtin", "builtin-group"), listed("usb-mic")];
  deviceChangeListeners = [];
  receivedLevel = null;
  sentLevel = null;
  audioSender = {
    track: null,
    replaceTrack: vi.fn(async (t: FakeTrack | null) => {
      audioSender.track = t;
    }),
  };
  globalThis.RTCPeerConnection = function FakeRTCPeerConnection() {
    return {
      connectionState: "new",
      signalingState: "stable",
      close: vi.fn(),
      addTrack: vi.fn((t: FakeTrack) => {
        if (t.kind === "audio") audioSender.track = t;
      }),
      getSenders: () => [audioSender],
      getReceivers: () => [{ track: { kind: "audio", stop: () => {} }, getSynchronizationSources: () => (receivedLevel === null ? [] : [{ audioLevel: receivedLevel }]) }],
      getStats: async () => new Map(sentLevel === null ? [] : [["src", { type: "media-source", kind: "audio", audioLevel: sentLevel }]]),
      createDataChannel: () => ({ readyState: "connecting", send: vi.fn(), onmessage: null }),
    };
  } as unknown as typeof RTCPeerConnection;

  let mics = 0;
  // A device asked for exactly, or the system default.
  getUserMedia.mockReset().mockImplementation(async (constraints: MediaStreamConstraints) => {
    const exact = ((constraints.audio as MediaTrackConstraints | undefined)?.deviceId as { exact?: string } | undefined)?.exact;
    const group = listedMics.find((d) => d.deviceId === (exact ?? "default"))?.groupId ?? "none";
    return stream([track("audio", `mic-${++mics}`, group)]);
  });
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    value: {
      getUserMedia,
      enumerateDevices: async () => listedMics.map((d) => ({ kind: "audioinput", ...d })),
      addEventListener: (type: string, fn: () => void) => {
        if (type === "devicechange") deviceChangeListeners.push(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "devicechange") deviceChangeListeners = deviceChangeListeners.filter((l) => l !== fn);
      },
    },
    configurable: true,
  });
});

afterEach(() => {
  globalThis.RTCPeerConnection = originalPC;
});

async function voiceCall(inputDevice = "") {
  chosenMic = inputDevice;
  const ev = events();
  const engine = new WebCallEngine(ev, { inputDevice: () => chosenMic });
  await engine.start({ callId: "c1", callType: "voice", isCaller: true });
  return { engine, ev };
}

function audioConstraints(call: number): MediaTrackConstraints {
  return (getUserMedia.mock.calls[call][0] as MediaStreamConstraints).audio as MediaTrackConstraints;
}

describe("the call's microphone", () => {
  // Asked for as a preference, Chrome opens the system default whichever mic was named (measured on
  // macOS/Electron, 2026-12-05): the call never used the chosen mic.
  it("should capture from the microphone chosen in voice settings, exactly", async () => {
    await voiceCall("usb-mic");

    expect(audioConstraints(0).deviceId).toEqual({ exact: "usb-mic" });
  });

  it("should use the system default when the chosen microphone is not plugged in", async () => {
    unplug("usb-mic");

    await voiceCall("usb-mic");

    expect(audioConstraints(0).deviceId).toBeUndefined();
  });

  it("should fall back to the system default when the chosen microphone will not open", async () => {
    getUserMedia.mockImplementationOnce(async () => {
      throw new DOMException("Could not start audio source", "NotReadableError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await voiceCall("usb-mic");

    expect(audioConstraints(1).deviceId).toBeUndefined();
    expect(audioSender.track?.label).toBe("mic-1");
  });

  it("should not open the microphone before channel voice has let go of it", async () => {
    let letGo!: () => void;
    voiceRelease.promise = new Promise((r) => (letGo = r));
    const started = voiceCall("usb-mic");
    await new Promise((r) => setTimeout(r, 10));
    expect(getUserMedia).not.toHaveBeenCalled();

    letGo();
    await started;

    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("should leave the choice to the system when none is set", async () => {
    await voiceCall("");

    expect(audioConstraints(0).deviceId).toBeUndefined();
  });

  it("should carry on with another microphone when the one in use is unplugged", async () => {
    await voiceCall("usb-mic");
    const unplugged = audioSender.track!;

    unplugged.end();
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenCalled());

    expect(audioSender.track?.label).toBe("mic-2");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("should keep a muted call muted on the replacement microphone", async () => {
    const { engine } = await voiceCall();
    engine.setMicEnabled(false);

    audioSender.track!.end();
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenCalled());

    expect(audioSender.track?.enabled).toBe(false);
  });

  it("should mute the replacement microphone when the user mutes during the swap", async () => {
    const { engine } = await voiceCall();
    let finishSwap!: () => void;
    audioSender.replaceTrack = vi.fn((t: FakeTrack) => new Promise<void>((resolve) => {
      audioSender.track = t;
      finishSwap = resolve;
    }));

    audioSender.track!.end();
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenCalled());
    engine.setMicEnabled(false);
    finishSwap();
    const replacement = (await getUserMedia.mock.results[1].value).getAudioTracks()[0] as FakeTrack;

    await vi.waitFor(() => expect(replacement.enabled).toBe(false));
  });

  it("should not reopen a microphone for a call that has ended", async () => {
    const { engine } = await voiceCall();
    const inUse = audioSender.track!;
    engine.close();

    inUse.end();
    await new Promise((r) => setTimeout(r, 10));

    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("should release the replacement microphone when the call ends during the swap", async () => {
    const { engine } = await voiceCall();
    let finishSwap!: () => void;
    audioSender.replaceTrack = vi.fn(() => new Promise<void>((resolve) => {
      finishSwap = resolve;
    }));

    audioSender.track!.end();
    await vi.waitFor(() => expect(audioSender.replaceTrack).toHaveBeenCalled());
    engine.close();
    finishSwap();
    const replacement = (await getUserMedia.mock.results[1].value).getAudioTracks()[0] as FakeTrack;

    await vi.waitFor(() => expect(replacement.stop).toHaveBeenCalled());
  });

  it("should release the replacement and tell the user when it cannot be sent", async () => {
    const { ev } = await voiceCall();
    audioSender.replaceTrack = vi.fn(async () => {
      throw new Error("InvalidStateError");
    });

    audioSender.track!.end();
    await vi.waitFor(() => expect(ev.onMicrophoneLost).toHaveBeenCalled());
    const replacement = (await getUserMedia.mock.results[1].value).getAudioTracks()[0] as FakeTrack;

    expect(replacement.stop).toHaveBeenCalled();
  });

  // ─── Following the chosen microphone mid-call, as a voice channel does ───

  it("should move the call to a microphone chosen mid-call", async () => {
    const { engine } = await voiceCall("usb-mic");

    chosenMic = "builtin";
    engine.followInputDevice();

    await vi.waitFor(() => expect(capturedGroup()).toBe("builtin-group"));
    expect(audioConstraints(1).deviceId).toEqual({ exact: "builtin" });
  });

  it("should move a call on Default to a headset that becomes the default", async () => {
    await voiceCall("");

    plugIn(listed("headset"));
    makeDefault("headset");

    await vi.waitFor(() => expect(capturedGroup()).toBe("headset-group"));
  });

  it("should come back to the chosen microphone when it is plugged in again", async () => {
    await voiceCall("usb-mic");
    unplug("usb-mic");
    audioSender.track!.end();
    await vi.waitFor(() => expect(capturedGroup()).toBe("builtin-group"));

    plugIn(listed("usb-mic"));

    await vi.waitFor(() => expect(capturedGroup()).toBe("usb-mic-group"));
  });

  it("should follow the default while the chosen microphone is unplugged", async () => {
    await voiceCall("usb-mic");
    unplug("usb-mic");
    audioSender.track!.end();
    await vi.waitFor(() => expect(capturedGroup()).toBe("builtin-group"));

    plugIn(listed("headset"));
    makeDefault("headset");

    await vi.waitFor(() => expect(capturedGroup()).toBe("headset-group"));
  });

  it("should leave a microphone that is already the chosen one alone", async () => {
    await voiceCall("usb-mic");

    plugIn(listed("headset"));
    await new Promise((r) => setTimeout(r, 10));

    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("should keep a muted call muted when it moves to another microphone", async () => {
    const { engine } = await voiceCall("usb-mic");
    engine.setMicEnabled(false);

    chosenMic = "builtin";
    engine.followInputDevice();

    await vi.waitFor(() => expect(capturedGroup()).toBe("builtin-group"));
    expect(audioSender.track?.enabled).toBe(false);
  });

  it("should stop following devices once the call ends", async () => {
    const { engine } = await voiceCall("");
    engine.close();

    plugIn(listed("headset"));
    makeDefault("headset");
    await new Promise((r) => setTimeout(r, 10));

    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  // ─── Reopening for the silent-capture monitor ───

  it("should reopen the microphone in use on the same sender", async () => {
    const { engine } = await voiceCall("usb-mic");
    const dead = audioSender.track!;

    await engine.watchedMicrophone().reopen();

    expect(dead.stop).toHaveBeenCalled();
    expect(audioSender.track).not.toBe(dead);
    expect(capturedGroup()).toBe("usb-mic-group");
  });

  it("should report a reopen that found no microphone to the monitor, not with a toast", async () => {
    const { engine, ev } = await voiceCall("usb-mic");
    getUserMedia.mockImplementation(async () => {
      throw new DOMException("Could not start audio source", "NotReadableError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(engine.watchedMicrophone().reopen()).rejects.toThrow();
    expect(ev.onMicrophoneLost).not.toHaveBeenCalled();
  });

  // ─── Speaking rings ───

  it("should report the levels WebRTC measures for what is sent and received", async () => {
    const { engine } = await voiceCall();
    receivedLevel = 0.2;
    sentLevel = 0.05;

    expect(await engine.audioLevels()).toEqual({ local: 0.05, remote: 0.2 });
  });

  it("should report no level where the browser measures none", async () => {
    const { engine } = await voiceCall();

    expect(await engine.audioLevels()).toEqual({ local: null, remote: null });
  });
});
