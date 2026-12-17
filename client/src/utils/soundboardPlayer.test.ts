import { afterEach, expect, it, vi } from "vitest";
import { reportMedia } from "../errorReporting";
vi.mock("../errorReporting", () => ({ reportMedia: vi.fn() }));
import { playClip } from "./soundboardPlayer";

vi.mock("./constants", () => ({ getCapacitorPlatform: () => "ios" }));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("reports the HTTP stage and fallback failure without the signed clip URL", async () => {
  vi.stubGlobal("AudioContext", class { state = "running"; close = async () => {}; });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403 })));
  vi.stubGlobal("Audio", class {
    play = async () => { throw new DOMException("secret", "NotAllowedError"); };
    pause = vi.fn();
    addEventListener = vi.fn();
  });
  const ended = vi.fn();
  playClip("/private.wav?key=secret", 0.5, ended, "channel");
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  expect(vi.mocked(reportMedia).mock.calls).toEqual([
    ["soundboard.download.failed", { scope: "channel", code: 403 }],
    ["soundboard.playback.blocked", { scope: "channel" }],
  ]);
});

it("falls back once when WebKit leaves resume pending", async () => {
  const play = vi.fn(async () => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("Audio", class {
    play = play;
    pause = vi.fn();
    addEventListener = vi.fn();
  });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) })));
  vi.stubGlobal("AudioContext", class {
    state = "suspended";
    resume = () => new Promise<void>(() => {});
    close = async () => {};
    decodeAudioData = async () => ({});
  });
  const clip = playClip("/audio.wav", 0.5, vi.fn());
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(reportMedia).toHaveBeenCalledWith("soundboard.context.failed", expect.anything());
  clip.stop();
});

it.each([true, false])("plays the signed clip through iOS gain only while still in the room (left=%s)", async (left) => {
  const start = vi.fn();
  const close = vi.fn(async () => {});
  const gain = { value: 0 };
  let resolve!: (buffer: ArrayBuffer) => void;
  const body = new Promise<ArrayBuffer>((done) => { resolve = done; });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: () => body })));
  vi.stubGlobal("AudioContext", class {
    state = "running";
    close = close;
    decodeAudioData = async () => ({});
    createGain = () => ({ gain, connect: vi.fn() });
    createBufferSource = () => ({ start, connect: vi.fn() });
  });
  const clip = playClip("/audio.wav", 0.5, vi.fn());
  await Promise.resolve();
  clip.volume = 0.3;
  if (left) clip.stop();
  resolve(new ArrayBuffer(4));
  await new Promise((done) => setTimeout(done, 0));
  expect(reportMedia).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledTimes(left ? 0 : 1);
  if (!left) expect(gain.value).toBe(0.3);
  clip.stop();
  expect(close).toHaveBeenCalledOnce();
});
