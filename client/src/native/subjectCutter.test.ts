import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ availability: vi.fn(), cut: vi.fn() }));
vi.mock("@capacitor/core", async (load) => ({ ...await load<typeof import("@capacitor/core")>(), registerPlugin: () => plugin }));
const phone = vi.hoisted(() => ({ is: true }));
vi.mock("../utils/constants", async (load) => ({ ...await load<typeof import("../utils/constants")>(), isCapacitor: () => phone.is }));
vi.mock("../utils/imageEncoding", async (load) => ({
  ...await load<typeof import("../utils/imageEncoding")>(), hasTransparentPixels: () => false,
  encodeCanvas: async (canvas: HTMLCanvasElement) => new Blob([`${canvas.width}x${canvas.height}`]),
}));

import { CUT_TIMEOUT_MS, findSubject, subjectBox, subjectCutterState } from "./subjectCutter";

const size = { width: 3072, height: 1536 };
/** What is left after the cut, as the small copy sees it. */
let left: { x: number; y: number }[];

beforeEach(() => {
  phone.is = true;
  left = [{ x: 64, y: 32 }, { x: 127, y: 95 }];
  plugin.availability.mockReset();
  plugin.cut.mockReset().mockResolvedValue({ image: "Y3V0" });
  HTMLImageElement.prototype.decode = async () => {};
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (const { x, y } of left) data[(y * width + x) * 4 + 3] = 255;
      return { data, width, height };
    },
  } as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("the phone's own cutter", () => {
  it("should not be there in a browser, on a phone without it, or when it does not answer", async () => {
    plugin.availability.mockResolvedValueOnce({ state: "ready" }).mockRejectedValueOnce(new Error("not implemented"));
    expect(await subjectCutterState()).toBe("ready");
    expect(await subjectCutterState()).toBe("unsupported");
    phone.is = false;
    expect(await subjectCutterState()).toBe("unsupported");
    expect(plugin.availability).toHaveBeenCalledTimes(2);
  });

  it("should send a scaled copy and place the subject in the picture's own pixels", async () => {
    const found = await findSubject("blob:x", size);
    expect(atob(plugin.cut.mock.calls[0][0].image)).toBe("1536x768");
    // Seen at 64..127 by 32..95 in a copy twelve times smaller, with a pixel to spare on each side.
    expect(found).toMatchObject({ box: { x: 63 * 12, y: 31 * 12, width: 66 * 12, height: 66 * 12 } });
  });

  it("should call an empty result no subject", async () => {
    left = [];
    expect(await findSubject("blob:x", size)).toBe("none");
  });

  it.each([["none", "none"], ["downloading", "downloading"], ["failed", "failed"], [undefined, "failed"]])(
    "should name what the system says (%s)", async (code, failure) => {
      plugin.cut.mockRejectedValue(Object.assign(new Error("x"), { code }));
      expect(await findSubject("blob:x", size)).toBe(failure);
    });

  it("should stop waiting for a system that never answers", async () => {
    vi.useFakeTimers();
    plugin.cut.mockReturnValue(new Promise(() => {}));
    const found = findSubject("blob:x", size);
    await vi.advanceTimersByTimeAsync(CUT_TIMEOUT_MS);
    expect(await found).toBe("slow");
  });
});

it("should keep the box in the picture when the subject touches its edges", () => {
  const pixels = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) };
  expect(subjectBox(pixels, { width: 200, height: 100 })).toEqual({ x: 0, y: 0, width: 200, height: 100 });
});
