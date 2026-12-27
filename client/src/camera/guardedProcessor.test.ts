/** Runs LiveKit's real transformer; only the model, the graphics card and the frames are stand-ins. */
import * as library from "@livekit/track-processors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGuardedProcessor, type GuardedProcessorOptions } from "./guardedProcessor";

class Frame {
  codedWidth = 1280;
  codedHeight = 720;
  displayWidth = 1280;
  displayHeight = 720;
  timestamp = 1;
  close = vi.fn();
  source: unknown;
  constructor(source: unknown) { this.source = source; }
  clone() { return new Frame(this.source); }
}
type Mask = (frame: unknown, at: number, done: (result: object) => void) => void;
const finds: Mask = (_, __, done) => done({ confidenceMasks: [{ getAsWebGLTexture: () => ({}) }], close() {} });
const fails: Mask = () => { throw new Error("graph has errors"); };
const answersNothing: Mask = () => {};

const sent: Frame[] = [];
const onFrame = vi.fn();
const onRefused = vi.fn();
const controller = { enqueue: (frame: Frame) => sent.push(frame) } as unknown as TransformStreamDefaultController<VideoFrame>;
let setBackgroundImage = vi.fn(async () => {});

/** A transformer as it is after init, with a page that is never painted. */
function start(background: GuardedProcessorOptions["background"]) {
  const { transformer } = createGuardedProcessor(library, { background, assetPaths: {}, onFrame, onRefused });
  const model = { segmentForVideo: finds };
  Object.assign(transformer, {
    canvas: { width: 0, height: 0 },
    inputVideo: { requestVideoFrameCallback: () => 0 },
    imageSegmenter: model,
    gl: { renderFrame() {}, updateMask() {}, setAlphaRange() {}, setBlurRadius() {}, setBackgroundDisabled() {}, setBackgroundImage },
  });
  const camera = async () => {
    const frame = new Frame("camera");
    await transformer.transform(frame as unknown as VideoFrame, controller);
    return frame;
  };
  return { transformer, model, camera };
}

beforeEach(() => {
  vi.stubGlobal("VideoFrame", Frame);
  vi.stubGlobal("Image", class {
    onload = () => {};
    set src(_: string) { queueMicrotask(() => this.onload()); }
  });
  vi.stubGlobal("createImageBitmap", async () => ({}));
  setBackgroundImage = vi.fn(async () => {});
  sent.length = 0;
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("createGuardedProcessor", () => {
  it("should send the first frame processed, even in a tab that is never painted", async () => {
    const { transformer, camera } = start({ blurRadius: 40 });
    await camera();
    expect(sent.map((frame) => frame.source)).toEqual([transformer.canvas]);
    expect(onFrame).toHaveBeenCalledOnce();
  });

  it("should send nothing while the model fails, and say so for every frame", async () => {
    const { model, camera } = start({ blurRadius: 40 });
    await camera();
    model.segmentForVideo = fails;
    for (let i = 0; i < 50; i++) await camera();
    expect(sent).toHaveLength(1);
    expect(onFrame).toHaveBeenCalledOnce();
    expect(onRefused).toHaveBeenCalledTimes(50);
    model.segmentForVideo = finds;
    await camera();
    expect(sent).toHaveLength(2);
  });

  it("should send nothing when the model does not answer", () => {
    const { model, camera } = start({ blurRadius: 40 });
    model.segmentForVideo = answersNothing;
    void camera();
    expect(sent).toHaveLength(0);
    expect(onRefused).toHaveBeenCalledOnce();
  });

  it("should send nothing until the picture for behind the person is there", async () => {
    const { transformer, camera } = start({ imagePath: "blob:office" });
    await camera();
    expect(sent).toHaveLength(0);
    await transformer.loadAndSetBackground("blob:office");
    await camera();
    expect(sent).toHaveLength(1);
  });

  it("should send nothing when that picture cannot be put on the graphics card", async () => {
    const { transformer, camera } = start({ imagePath: "blob:office" });
    setBackgroundImage.mockRejectedValue(new Error("no memory"));
    await expect(transformer.loadAndSetBackground("blob:office")).rejects.toThrow();
    await camera();
    expect(sent).toHaveLength(0);
  });
});
