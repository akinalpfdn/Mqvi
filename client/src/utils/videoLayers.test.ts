import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ addFrame: vi.fn(), discard: vi.fn() }));
vi.mock("@capacitor/core", async (load) => ({
  ...await load<typeof import("@capacitor/core")>(),
  registerPlugin: (name: string) => (name === "ShotCamera" ? { discard: phone.discard } : phone),
}));
vi.mock("./photoPaint", () => ({ paintFinished: vi.fn() }));
import type { VideoFacts } from "../native/videoEdit";
import type { StickerFrames } from "../stores/photoSessionStore";
import { untouched, type Stamp } from "./photoEdit";
import { frameTimer, videoJob } from "./videoLayers";

/** Which frames are kept, and how long each stands. */
function timed(...delays: number[]) {
  const timer = frameTimer();
  const kept: [index: number, ms: number][] = [];
  delays.forEach((delay, i) => {
    const step = timer.next(delay);
    if (!step) return;
    if (kept.length) kept[kept.length - 1][1] = step.beforeMs;
    kept.push([i, 0]);
  });
  kept[kept.length - 1][1] = timer.end();
  return kept;
}

describe("the frames of a moving sticker", () => {
  it("should all stay when a video can show them", () => {
    expect(timed(200, 33, 34, 40)).toEqual([[0, 200], [1, 33], [2, 34], [3, 40]]);
  });

  it("should be halved at twice the pace of a video, and take as long as before", () => {
    const kept = timed(...Array<number>(600).fill(1000 / 60));
    expect(kept.length).toBeLessThanOrEqual(301);
    expect(kept.reduce((sum, [, ms]) => sum + ms, 0)).toBe(10_000);
  });

  it("should stand a tenth of a second when they say next to nothing, as in a player", () => {
    expect(timed(0, 5)).toEqual([[0, 100], [1, 100]]);
  });
});

describe("a moving sticker on a video", () => {
  const facts = { width: 100, height: 100, durationMs: 1000, hasSound: false } as VideoFacts;
  const plan = { width: 100, height: 100, videoBits: 1, audioBits: 0, bytes: 1 };
  const video = { path: "/v.mp4", name: "v", size: 1, mimeType: "video/mp4", from: "camera" as const };
  const moving = new Blob(["sticker"], { type: "image/webp" });
  const cat = (id: number, over: Partial<Stamp> = {}): Stamp =>
    ({ kind: "stamp", id, x: 50, y: 50, scale: 1, turn: 0, width: 20, height: 20, picture: {} as CanvasImageSource, moving, ...over });
  const edit = (...items: Stamp[]) => ({ ...untouched({ width: 100, height: 100 }), items });
  let frames: StickerFrames;

  beforeEach(() => {
    frames = new Map();
    phone.addFrame.mockReset().mockImplementation(async ({ path }) => ({ path: path ?? "/shots/1.frames" }));
    phone.discard.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("ImageDecoder", class {
      completed = Promise.resolve();
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 3 } };
      decode = async () => ({ image: { duration: 100_000, displayWidth: 1024, displayHeight: 512, close: () => {} } });
      close = () => {};
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect: vi.fn(), drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["f"])));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("should go over frame by frame, once for all of its places and tries", async () => {
    const making = { frames, signal: new AbortController().signal };
    const { layers } = await videoJob(video, facts, edit(cat(1), cat(2, { scale: 2 })), plan, making);
    await videoJob(video, facts, edit(cat(1)), plan, making);
    expect(phone.addFrame.mock.calls.map(([frame]) => [frame.path, frame.ms])).toEqual([[undefined, 100], ["/shots/1.frames", 100], ["/shots/1.frames", 100]]);
    expect(layers).toMatchObject([{ frames: "/shots/1.frames", width: 20 }, { frames: "/shots/1.frames", width: 40 }]);
  });

  it("should end between two frames when it is stopped, leave nothing, and be made again the next time", async () => {
    const stopper = new AbortController();
    phone.addFrame.mockImplementationOnce(async () => { stopper.abort(); return { path: "/shots/1.frames" }; });
    await expect(videoJob(video, facts, edit(cat(1)), plan, { frames, signal: stopper.signal })).rejects.toThrow("stopped");
    expect(phone.addFrame).toHaveBeenCalledTimes(1);
    expect(phone.discard).toHaveBeenCalledWith({ path: "/shots/1.frames" });
    expect(frames.size).toBe(0);
  });
});
