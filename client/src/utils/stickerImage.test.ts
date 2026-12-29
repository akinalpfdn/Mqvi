/** What a picked picture needs before the server takes it as a sticker. The files are the server's own test pictures. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const encode = vi.hoisted(() => vi.fn());
vi.mock("./imageEncoding", async (load) => ({ ...await load<typeof import("./imageEncoding")>(), encodeCanvas: encode }));

import { encodeSticker, isAnimatedPicture, isSeeThrough, readPicture } from "./stickerImage";
import type { StickerLibrary } from "../types";

const limits: StickerLibrary["limits"] = {
  max_edge: 512, min_edge: 16, max_bytes: 1000, max_animated_bytes: 2000, max_duration_ms: 10_000,
  max_packs: 20, max_per_user: 500,
};
const sample = (name: string) => new Uint8Array(readFileSync(`../server/pkg/imageinfo/testdata/${name}`));
const file = (bytes: Uint8Array, size = bytes.length) => {
  const padded = new Uint8Array(size);
  padded.set(bytes);
  return new File([padded], "picture");
};

const large = (width: number, height: number) => ({ still: new Blob(), width, height, fits: false });

let picture: { width: number; height: number };
const drawn: { width: number; height: number }[] = [];
const clip = vi.fn();
beforeEach(() => {
  picture = { width: 200, height: 100 };
  drawn.length = 0;
  clip.mockClear();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...picture, close: vi.fn() })));
  vi.stubGlobal("Path2D", class { d: string; constructor(d: string) { this.d = d; } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(), clip, drawImage: vi.fn() } as never;
  } as never);
  encode.mockReset().mockImplementation(async (canvas: HTMLCanvasElement) => {
    drawn.push({ width: canvas.width, height: canvas.height });
    return new Blob(["x"]);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a moving picture", () => {
  it.each(["moving.gif", "moving.png", "moving.webp"])("should be told from a still one by its bytes (%s)", (name) => {
    expect(isAnimatedPicture(sample(name))).toBe(true);
  });

  it.each(["still.gif", "still.png", "lossy.webp", "lossless.webp", "lossy_alpha.webp"])("should not be seen in %s", (name) => {
    expect(isAnimatedPicture(sample(name))).toBe(false);
  });

  it.each(["moving.gif", "moving.png", "moving.webp"])("should not trip over %s cut anywhere", (name) => {
    const whole = sample(name);
    for (let length = 0; length < whole.length; length++) expect(() => isAnimatedPicture(whole.slice(0, length))).not.toThrow();
  });

  it("should go up as it is, since a canvas would keep one frame of it", async () => {
    const moving = file(sample("moving.webp"));
    expect(await readPicture(moving, limits)).toEqual({ moving });
  });

  it("should be refused over its size limit, before any upload", async () => {
    expect(await readPicture(file(sample("moving.gif"), 2001), limits)).toEqual({ refused: "stickerTooLarge" });
  });
});

describe("a still picture", () => {
  const read = async (source: File) => {
    const result = await readPicture(source, limits);
    if (!("still" in result)) throw new Error("not a still picture");
    return result;
  };

  it("should keep its bytes when it already fits and is taken whole", async () => {
    const still = file(sample("still.png"));
    const result = await read(still);
    expect(result).toEqual({ still, width: 200, height: 100, fits: true });
    expect(await encodeSticker(result, limits)).toBe(still);
    expect(encode).not.toHaveBeenCalled();
  });

  it("should be encoded when it is too large in pixels, in bytes, or of a kind the server does not take", async () => {
    const small = [file(sample("still.png"), 1001), file(new Uint8Array([0xff, 0xd8, 0xff]))];
    for (const source of small) expect((await read(source)).fits).toBe(false);
    picture = { width: 4000, height: 3000 };
    expect((await read(file(sample("still.png")))).fits).toBe(false);
  });

  it("should be encoded when it is cut, even one that fits, with only the part and its shape drawn", async () => {
    const result = await read(file(sample("still.png")));
    await encodeSticker(result, limits, { shape: "circle", box: { x: 10, y: 20, width: 50, height: 50 } });
    expect(drawn).toEqual([{ width: 50, height: 50 }]);
    expect(clip.mock.calls[0][0].d).toBe("M10 45a25 25 0 1 1 50 0a25 25 0 1 1 -50 0Z");
  });

  it("should be refused when nothing can read it, or it is too small to see", async () => {
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error("not a picture"));
    expect(await readPicture(new File(["text"], "a.png"), limits)).toEqual({ refused: "stickerInvalidImage" });
    picture = { width: 300, height: 8 };
    expect(await readPicture(file(sample("still.png")), limits)).toEqual({ refused: "stickerDimensions" });
  });

  it("should be scaled into the box with its shape, and asked for with transparency", async () => {
    expect(await encodeSticker(large(4000, 2000), limits)).toBeInstanceOf(Blob);
    expect(drawn).toEqual([{ width: 512, height: 256 }]);
    expect(encode.mock.calls[0][1]).toEqual({ alpha: true });
  });

  it("should lose pixels until it is small enough, and give up rather than go over", async () => {
    const square = large(2000, 2000);
    encode.mockResolvedValueOnce(new Blob(["x".repeat(1001)]));
    expect((await encodeSticker(square, limits))?.size).toBe(1);
    expect(drawn).toEqual([{ width: 384, height: 384 }]);
    encode.mockResolvedValue(new Blob(["x".repeat(1001)]));
    expect(await encodeSticker(square, limits)).toBeNull();
    // 512 by 26 may still be tried, 192 by 10 is thinner than the server takes.
    encode.mockClear();
    expect(await encodeSticker(large(2000, 100), limits)).toBeNull();
    expect(encode).toHaveBeenCalledTimes(2);
  });
});

it("should tell a cut-out from a picture that fills its frame", async () => {
  const alpha = [255, 255];
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((() => ({
    drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(alpha.flatMap((a) => [0, 0, 0, a])) }),
  })) as never);
  expect(await isSeeThrough(new Blob())).toBe(false);
  alpha[1] = 0;
  expect(await isSeeThrough(new Blob())).toBe(true);
});
