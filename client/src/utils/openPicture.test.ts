import { afterEach, expect, it, vi } from "vitest";
import { openPicture } from "./openPicture";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("should let the browser turn a photo upright where it can", async () => {
  const open = vi.fn(async () => "bitmap");
  vi.stubGlobal("createImageBitmap", open);
  const file = new Blob(["x"]);
  expect(await openPicture(file)).toBe("bitmap");
  expect(open).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });
});

it("should draw it upright itself on a Safari that refuses to", async () => {
  const open = vi.fn(async (_from: unknown, options?: object) => {
    if (options) throw new TypeError("no such orientation");
    return "bitmap";
  });
  vi.stubGlobal("createImageBitmap", open);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:p", revokeObjectURL: vi.fn() }));
  vi.stubGlobal("Image", class { naturalWidth = 8000; naturalHeight = 6000; src = ""; decode = async () => {}; });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  expect(await openPicture(new Blob(["x"]))).toBe("bitmap");
  const canvas = open.mock.lastCall![0] as HTMLCanvasElement;
  // iOS gives a canvas no more than 16 million pixels.
  expect(canvas.width * canvas.height).toBeLessThanOrEqual(16_000_000);
  expect(canvas.width / canvas.height).toBeCloseTo(4 / 3, 2);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:p");
});

it("should fail with what cannot be opened at all", async () => {
  vi.stubGlobal("createImageBitmap", async () => { throw new Error("no picture"); });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:p", revokeObjectURL: vi.fn() }));
  vi.stubGlobal("Image", class { decode = async () => { throw new Error("not decoded"); }; });
  await expect(openPicture(new Blob(["x"]))).rejects.toThrow();
});
