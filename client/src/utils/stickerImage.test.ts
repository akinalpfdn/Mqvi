/** What a picked picture needs before the server takes it as a sticker. The files are the server's own test pictures. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const encode = vi.hoisted(() => vi.fn());
vi.mock("./imageEncoding", async (load) => ({ ...await load<typeof import("./imageEncoding")>(), encodeCanvas: encode }));

import { encodeSticker, isAnimatedPicture, readPicture } from "./stickerImage";
import type { StickerLibrary } from "../types";

const limits: StickerLibrary["limits"] = {
  max_edge: 512, min_edge: 16, max_bytes: 1000, max_animated_bytes: 2000, max_duration_ms: 10_000,
  max_per_pack: 100, max_packs: 20, max_per_user: 500,
};
const sample = (name: string) => new Uint8Array(readFileSync(`../server/pkg/imageinfo/testdata/${name}`));
const file = (bytes: Uint8Array, size = bytes.length) => {
  const padded = new Uint8Array(size);
  padded.set(bytes);
  return new File([padded], "picture");
};

let picture: { width: number; height: number };
const drawn: { width: number; height: number }[] = [];
beforeEach(() => {
  picture = { width: 200, height: 100 };
  drawn.length = 0;
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...picture, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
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
    expect(await readPicture(moving, limits)).toEqual({ upload: moving });
  });

  it("should be refused over its size limit, before any upload", async () => {
    expect(await readPicture(file(sample("moving.gif"), 2001), limits)).toEqual({ refused: "stickerTooLarge" });
  });
});

describe("a still picture", () => {
  it("should keep its bytes when it already fits", async () => {
    const still = file(sample("still.png"));
    expect(await readPicture(still, limits)).toEqual({ upload: still });
  });

  it("should be framed when it is too large in pixels, in bytes, or of a kind the server does not take", async () => {
    const heavy = file(sample("still.png"), 1001);
    expect(await readPicture(heavy, limits)).toEqual({ frame: heavy });
    const photo = file(new Uint8Array([0xff, 0xd8, 0xff]));
    expect(await readPicture(photo, limits)).toEqual({ frame: photo });
    picture = { width: 4000, height: 3000 };
    const wide = file(sample("still.png"));
    expect(await readPicture(wide, limits)).toEqual({ frame: wide });
  });

  it("should be refused when nothing can read it, or it is too small to see", async () => {
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error("not a picture"));
    expect(await readPicture(new File(["text"], "a.png"), limits)).toEqual({ refused: "stickerInvalidImage" });
    picture = { width: 300, height: 8 };
    expect(await readPicture(file(sample("still.png")), limits)).toEqual({ refused: "stickerDimensions" });
  });

  it("should be scaled into the box with its shape, and asked for with transparency", async () => {
    picture = { width: 4000, height: 2000 };
    expect(await encodeSticker(new Blob(), limits)).toBeInstanceOf(Blob);
    expect(drawn).toEqual([{ width: 512, height: 256 }]);
    expect(encode.mock.calls[0][1]).toEqual({ alpha: true });
  });

  it("should lose pixels until it is small enough, and give up rather than go over", async () => {
    picture = { width: 2000, height: 2000 };
    encode.mockResolvedValueOnce(new Blob(["x".repeat(1001)]));
    expect((await encodeSticker(new Blob(), limits))?.size).toBe(1);
    expect(drawn).toEqual([{ width: 384, height: 384 }]);
    encode.mockResolvedValue(new Blob(["x".repeat(1001)]));
    expect(await encodeSticker(new Blob(), limits)).toBeNull();
  });
});
