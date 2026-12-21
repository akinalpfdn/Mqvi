/**
 * Opening the mic when the chosen one will not open. Muted, push-to-talk or not yet published, the mic
 * is opened inside LiveKit, which does not retry an exact device request (LocalParticipant's
 * createTracks retries only a plain string), so every unmute failed for good.
 */
import { describe, it, expect, vi } from "vitest";
import type { LocalParticipant, Room } from "livekit-client";
import { cancelMicrophoneOpen, setMicrophoneEnabled } from "./setMicrophoneEnabled";

const busy = () => new DOMException("Could not start audio source", "NotReadableError");

function setup(opts: { published: boolean; asked: ConstrainDOMString; failures: number }) {
  const room = { options: { audioCaptureDefaults: { deviceId: opts.asked } } } as unknown as Room;
  const track = { constraints: { deviceId: opts.asked }, setDeviceId: vi.fn(async (id: string) => {
    track.constraints.deviceId = id;
    return true;
  }) };
  let failures = opts.failures;
  let enabled = false;
  const participant = {
    get isMicrophoneEnabled() { return enabled; },
    getTrackPublication: () => (opts.published ? { track } : undefined),
    setMicrophoneEnabled: vi.fn(async (on: boolean) => {
      if (failures > 0) {
        failures -= 1;
        throw busy();
      }
      enabled = on;
    }),
  } as unknown as LocalParticipant & { setMicrophoneEnabled: ReturnType<typeof vi.fn> };
  return { room, track, participant };
}

describe("setMicrophoneEnabled", () => {
  it("should open a muted mic on the default when the chosen one will not open", async () => {
    const { room, track, participant } = setup({ published: true, asked: { exact: "usb-headset" }, failures: 1 });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await setMicrophoneEnabled(room, participant, true);

    expect(track.setDeviceId).toHaveBeenCalledWith("default");
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledTimes(2);
    expect(room.options.audioCaptureDefaults?.deviceId).toBe("default");
  });

  it("should publish the first mic on the default when the chosen one will not open", async () => {
    const { room, participant } = setup({ published: false, asked: { exact: "usb-headset" }, failures: 1 });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await setMicrophoneEnabled(room, participant, true);

    expect(room.options.audioCaptureDefaults?.deviceId).toBe("default");
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledTimes(2);
  });

  it("should report the failure when even the default will not open", async () => {
    const { room, participant } = setup({ published: true, asked: { exact: "usb-headset" }, failures: 2 });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(setMicrophoneEnabled(room, participant, true)).rejects.toThrow("Could not start audio source");
  });

  it("should not retry a mic that was not asked for exactly", async () => {
    const { room, participant } = setup({ published: true, asked: "default", failures: 1 });

    await expect(setMicrophoneEnabled(room, participant, true)).rejects.toThrow();
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledTimes(1);
  });
});

it.each(["capture", "fallback"])("keeps the mic closed if PTT is released during %s", async (stage) => {
  const { room, participant, track } = setup({ published: true, asked: { exact: "usb" }, failures: 1 });
  const mute = () => setMicrophoneEnabled(room, participant, false);
  if (stage === "fallback") track.setDeviceId.mockImplementationOnce(async () => { await mute(); return true; });
  const opening = setMicrophoneEnabled(room, participant, true);
  if (stage === "capture") await mute();
  await opening;
  expect(participant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
});

describe("overlapping microphone requests", () => {
  function deferredMic() {
    const { room, participant } = setup({ published: false, asked: { exact: "usb" }, failures: 0 });
    let enabled = false;
    Object.defineProperty(participant, "isMicrophoneEnabled", { get: () => enabled });
    let finish!: (error?: Error) => void;
    const first = new Promise<void>((resolve, reject) => {
      finish = (error) => error ? reject(error) : resolve();
    });
    const toggle = vi.fn(async (on: boolean) => {
      if (on && room.options.audioCaptureDefaults?.deviceId !== "default") await first;
      enabled = on;
    });
    Object.assign(participant, { setMicrophoneEnabled: toggle });
    return { request: (on: boolean) => setMicrophoneEnabled(room, participant, on), finish, toggle, participant };
  }

  it.each([false, true])("shares first capture and its fallback (busy: %s)", async (busyDevice) => {
    const { request, finish, toggle, participant } = deferredMic();
    const requests = [request(true), request(true)];
    finish(busyDevice ? busy() : undefined);
    await Promise.all(requests);
    expect(participant.isMicrophoneEnabled).toBe(true);
    expect(toggle).toHaveBeenCalledTimes(busyDevice ? 2 : 1);
  });

  it("allows immediate PTT release and closes a late publication", async () => {
    const { request, finish, participant } = deferredMic();
    const open = request(true);
    await request(false);
    finish();
    await open;
    expect(participant.isMicrophoneEnabled).toBe(false);
  });

  it("does not let release and press start a parallel capture", async () => {
    const { request, finish, toggle, participant } = deferredMic();
    const open = request(true);
    const release = request(false);
    const press = request(true);
    expect(toggle.mock.calls.filter(([on]) => on)).toHaveLength(1);
    finish(busy());
    await Promise.all([open, release, press]);
    expect(participant.isMicrophoneEnabled).toBe(true);
  });

  it("discards a capture that completed after the room was retired", async () => {
    const { request, finish, participant } = deferredMic();
    const open = request(true);
    cancelMicrophoneOpen(participant);
    finish();
    await open;
    expect(participant.isMicrophoneEnabled).toBe(false);
  });

  it("does not retry an OS permission denial on another microphone", async () => {
    const { request, finish, toggle } = deferredMic();
    const attempts = [request(true), request(true)];
    finish(new DOMException("Permission denied", "NotAllowedError"));
    const results = await Promise.allSettled(attempts);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("reports an empty SDK result and lets a later user action retry", async () => {
    const { request, toggle, finish, participant } = deferredMic();
    toggle.mockResolvedValueOnce(undefined);
    await expect(request(true)).rejects.toThrow(/microphone/i);
    finish();
    await request(true);
    expect(participant.isMicrophoneEnabled).toBe(true);
  });
});
