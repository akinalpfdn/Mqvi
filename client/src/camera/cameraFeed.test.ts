/** The promise under test: with an effect chosen, the bare room never leaves the device. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { CameraFeed, type CameraFeedOptions } from "./cameraFeed";
import { CameraEffectError } from "./effectSession";

type FakeTransformer = { transform: (frame: unknown, controller: { enqueue: (frame: unknown) => void }) => Promise<void> };
const pkg = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  transformer: null as unknown,
  /** The model finds the person in every frame. */
  finds: true,
  switchTo: vi.fn(async () => {}),
  destroy: vi.fn(async () => {}),
  setProcessor: vi.fn(async () => {}),
  stopProcessor: vi.fn(async () => {}),
  blocker: null as "browser" | "gpu" | null,
  canvas: new EventTarget(),
}));
// As the package does it: a frame comes out and is reported whether or not the model worked.
vi.mock("@livekit/track-processors", () => ({
  BackgroundTransformer: class {
    options: Record<string, unknown>;
    gl = {};
    destroy = pkg.destroy;
    segmentationResults: unknown;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      pkg.options.push(options);
      pkg.transformer = this;
    }
    async loadAndSetBackground() {}
    async transform(_: unknown, controller: { enqueue: (frame: unknown) => void }) {
      if (pkg.finds) this.segmentationResults = {};
      controller.enqueue({ close() {} });
      (this.options.onFrameProcessed as (stats: { filterTimeMs: number }) => void)({ filterTimeMs: 5 });
    }
  },
  BackgroundProcessorWrapper: class {
    transformer: unknown;
    switchTo = pkg.switchTo;
    canvas = pkg.canvas;
    constructor(transformer: unknown) { this.transformer = transformer; }
  },
}));
vi.mock("./effectSupport", () => ({ cameraEffectBlocker: () => pkg.blocker }));
vi.mock("livekit-client", () => ({
  LocalVideoTrack: class {
    raw: { stop: () => void };
    constructor(raw: { stop: () => void }) { this.raw = raw; }
    setProcessor = pkg.setProcessor;
    stopProcessor = pkg.stopProcessor;
    stop() { this.raw.stop(); }
  },
}));

const raw = Object.assign(new EventTarget(), { stop: vi.fn(), muted: false });
const capture = vi.fn();
const download = vi.fn();
const frame = () => void (pkg.transformer as FakeTransformer).transform({}, { enqueue: () => {} });
const settle = () => vi.advanceTimersByTimeAsync(0);

function open(overrides: Partial<CameraFeedOptions> = {}) {
  const abort = new AbortController();
  const options = {
    deviceId: "", signal: abort.signal, isWanted: () => true,
    onEnded: vi.fn(), onEffectFailed: vi.fn(), onEffectSlow: vi.fn(), ...overrides,
  };
  const opening = CameraFeed.open(options);
  const result = vi.fn();
  opening.then(result, result);
  return { opening, result, options, abort };
}

/** An opened feed with its effect running. */
async function openWith(effect: "blur" | "office") {
  useCameraEffectStore.getState().setEffect(effect);
  const attempt = open();
  await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
  await settle();
  await (pkg.transformer as { loadAndSetBackground: (path: unknown) => Promise<void> })
    .loadAndSetBackground(pkg.options.at(-1)!.imagePath);
  frame();
  return { ...attempt, feed: (await attempt.opening)! };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  pkg.options.length = 0;
  pkg.blocker = null;
  pkg.finds = true;
  pkg.setProcessor.mockImplementation(async () => {});
  raw.muted = false;
  capture.mockResolvedValue({ getVideoTracks: () => [raw] });
  download.mockImplementation(async () => new Response("file", { headers: { "content-type": "application/wasm" } }));
  vi.stubGlobal("fetch", download);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: capture } });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ close() {} })));
  URL.createObjectURL = vi.fn(() => "blob:background");
  useCameraEffectStore.getState().setEffect("none");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CameraFeed", () => {
  it("should download nothing when no effect is chosen", async () => {
    const feed = await open().opening;
    expect(feed).not.toBeNull();
    expect(download).not.toHaveBeenCalled();
    feed!.stop();
  });

  it("should hand the camera out only after a processed frame", async () => {
    useCameraEffectStore.getState().setEffect("blur");
    const { opening, result } = open();
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    await settle();
    expect(result).not.toHaveBeenCalled();
    frame();
    const feed = await opening;
    expect(feed).toBeInstanceOf(CameraFeed);
    // The package's own default leaves the room readable.
    expect(pkg.options[0]).toMatchObject({ blurRadius: 40 });
    feed!.stop();
  });

  it("should load the runtime from our own server", async () => {
    const { feed } = await openWith("office");
    const { assetPaths, imagePath } = pkg.options[0] as { assetPaths: Record<string, string>; imagePath: string };
    for (const url of Object.values(assetPaths)) expect(new URL(url).origin).toBe(window.location.origin);
    expect(imagePath).toBe("blob:background");
    feed.stop();
  });

  it.each(["browser", "gpu"] as const)("should not touch the camera when the device lacks the %s", async (blocker) => {
    pkg.blocker = blocker;
    useCameraEffectStore.getState().setEffect("blur");
    await expect(open().opening).rejects.toMatchObject({ reason: blocker });
    expect(capture).not.toHaveBeenCalled();
  });

  it("should stop the camera when the effect cannot start", async () => {
    pkg.setProcessor.mockRejectedValue(new Error("no wasm"));
    useCameraEffectStore.getState().setEffect("blur");
    await expect(open().opening).rejects.toBeInstanceOf(CameraEffectError);
    expect(raw.stop).toHaveBeenCalledOnce();
    expect(pkg.destroy).toHaveBeenCalledOnce();
  });

  it("should stop the camera when no processed frame ever comes", async () => {
    useCameraEffectStore.getState().setEffect("blur");
    const { result } = open();
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(result).toHaveBeenCalledWith(expect.any(CameraEffectError));
    expect(raw.stop).toHaveBeenCalledOnce();
  });

  it("should release the camera at once when the room is left while the effect starts", async () => {
    useCameraEffectStore.getState().setEffect("blur");
    const { opening, abort } = open();
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    abort.abort();
    expect(raw.stop).toHaveBeenCalledOnce();
    await expect(opening).resolves.toBeNull();
  });

  it("should reject when the device disappears while the effect starts", async () => {
    useCameraEffectStore.getState().setEffect("blur");
    const { opening, options } = open();
    const failed = expect(opening).rejects.toThrow();
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    raw.dispatchEvent(new Event("ended"));
    await failed;
    expect(options.onEnded).not.toHaveBeenCalled();
  });

  it("should open with the effect picked while the camera was opening", async () => {
    let grant!: (stream: unknown) => void;
    capture.mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
    const { result, opening } = open();
    await settle();
    useCameraEffectStore.getState().setEffect("blur");
    grant({ getVideoTracks: () => [raw] });
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    await settle();
    expect(result).not.toHaveBeenCalled();
    frame();
    (await opening)!.stop();
  });

  it("should keep the same processor between two effects", async () => {
    const { feed } = await openWith("blur");
    useCameraEffectStore.getState().setEffect("office");
    await vi.waitFor(() => expect(pkg.switchTo).toHaveBeenCalledWith({ mode: "virtual-background", imagePath: "blob:background" }));
    expect(pkg.setProcessor).toHaveBeenCalledOnce();
    expect(pkg.stopProcessor).not.toHaveBeenCalled();
    feed.stop();
  });

  it("should end on the last of several quick choices", async () => {
    const { feed } = await openWith("blur");
    useCameraEffectStore.getState().setEffect("office");
    useCameraEffectStore.getState().setEffect("none");
    await vi.waitFor(() => expect(pkg.stopProcessor).toHaveBeenCalledOnce());
    feed.stop();
  });

  it("should not touch the camera when the picture for behind the user cannot be read", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new DOMException("not an image"); }));
    useCameraEffectStore.getState().setEffect("library");
    await expect(open().opening).rejects.toMatchObject({ reason: "failed" });
    expect(capture).not.toHaveBeenCalled();
  });

  it("should give up on a model that keeps failing, but forgive a short failure", async () => {
    const { feed, options } = await openWith("blur");
    const fail = async (ms: number) => {
      pkg.finds = false;
      for (let at = 0; at < ms; at += 100) { frame(); await vi.advanceTimersByTimeAsync(100); }
    };
    await fail(2_000);
    pkg.finds = true;
    frame();
    await fail(2_000);
    expect(options.onEffectFailed).not.toHaveBeenCalled();
    await fail(1_200);
    expect(options.onEffectFailed).toHaveBeenCalledOnce();
    feed.stop();
  });

  it("should not lose the camera over an effect that was given up while it downloaded", async () => {
    let fail!: (error: Error) => void;
    const feed = (await open().opening)!;
    const { options } = open();
    download.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    useCameraEffectStore.getState().setEffect("seaside");
    await settle();
    useCameraEffectStore.getState().setEffect("none");
    fail(new Error("offline"));
    await settle();
    expect(raw.stop).not.toHaveBeenCalled();
    expect(options.onEffectFailed).not.toHaveBeenCalled();
    feed.stop();
  });

  it("should follow the next choice at once instead of waiting for a slow download", async () => {
    const { feed, options } = await openWith("blur");
    download.mockImplementation(() => new Promise(() => {}));
    useCameraEffectStore.getState().setEffect("mountains");
    await settle();
    useCameraEffectStore.getState().setEffect("none");
    await vi.waitFor(() => expect(pkg.stopProcessor).toHaveBeenCalledOnce());
    expect(pkg.switchTo).not.toHaveBeenCalled();
    expect(options.onEffectFailed).not.toHaveBeenCalled();
    feed.stop();
  });

  it("should open without waiting for an effect given up before the camera started", async () => {
    download.mockImplementation(() => new Promise(() => {}));
    useCameraEffectStore.getState().setEffect("mountains");
    const { opening } = open();
    await settle();
    useCameraEffectStore.getState().setEffect("none");
    const feed = await opening;
    expect(feed).not.toBeNull();
    expect(pkg.setProcessor).not.toHaveBeenCalled();
    feed!.stop();
  });

  it("should not wait for a download when the camera is turned off meanwhile", async () => {
    download.mockImplementation(() => new Promise(() => {}));
    useCameraEffectStore.getState().setEffect("library");
    const { opening, abort } = open();
    await settle();
    abort.abort();
    await expect(opening).resolves.toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it("should take an effect off that failed to start after it was given up", async () => {
    const attempt = open();
    const feed = (await attempt.opening)!;
    let fail!: (error: Error) => void;
    pkg.setProcessor.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    useCameraEffectStore.getState().setEffect("blur");
    await vi.waitFor(() => expect(pkg.setProcessor).toHaveBeenCalled());
    useCameraEffectStore.getState().setEffect("none");
    fail(new Error("no graphics memory"));
    await vi.waitFor(() => expect(pkg.stopProcessor).toHaveBeenCalledOnce());
    expect(attempt.options.onEffectFailed).not.toHaveBeenCalled();
    expect(raw.stop).not.toHaveBeenCalled();
    feed.stop();
  });

  it("should still turn the camera off when the effect that failed is the chosen one", async () => {
    const attempt = open();
    const feed = (await attempt.opening)!;
    pkg.setProcessor.mockRejectedValue(new Error("no graphics memory"));
    useCameraEffectStore.getState().setEffect("blur");
    await vi.waitFor(() => expect(attempt.options.onEffectFailed).toHaveBeenCalledOnce());
    feed.stop();
  });

  it("should report a frozen picture", async () => {
    const { feed, options } = await openWith("blur");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(options.onEffectFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(options.onEffectFailed).toHaveBeenCalledOnce();
    feed.stop();
  });

  it("should wait for a camera the system has paused", async () => {
    const { feed, options } = await openWith("blur");
    raw.muted = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(options.onEffectFailed).not.toHaveBeenCalled();
    feed.stop();
  });

  it("should report a lost graphics context, but not one lost by stopping", async () => {
    const first = await openWith("blur");
    pkg.canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(first.options.onEffectFailed).toHaveBeenCalledOnce();
    first.feed.stop();
    pkg.setProcessor.mockClear();
    const second = await openWith("blur");
    second.feed.stop();
    pkg.canvas.dispatchEvent(new Event("webglcontextlost"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.options.onEffectFailed).not.toHaveBeenCalled();
  });
});
