import { describe, expect, it } from "vitest";
import { planVideo } from "./videoPlan";

const MB = 1024 * 1024;
const upright = { width: 1080, height: 1920 };

describe("planVideo", () => {
  it("should keep a short video as fine as it is", () => {
    expect(planVideo(upright, 15_000, true, 100 * MB)).toEqual({ width: 1080, height: 1920, videoBits: 8_000_000, audioBits: 128_000, bytes: 15_240_000 });
  });

  it("should get smaller as it gets longer, and always fit", () => {
    const sides = [15, 60, 120, 300, 700].map((seconds) => {
      const plan = planVideo(upright, seconds * 1000, true, 25 * MB)!;
      expect(plan.bytes).toBeLessThan(25 * MB);
      return plan.width;
    });
    expect(sides).toEqual([1080, 720, 480, 360, 240]);
  });

  it("should say when it cannot fit at all", () => {
    expect(planVideo(upright, 3_600_000, true, 25 * MB)).toBeNull();
  });

  it("should make a 4K video smaller, leave a small one its size, and keep sides even", () => {
    expect(planVideo({ width: 3840, height: 2160 }, 10_000, true, 100 * MB)).toMatchObject({ width: 1920, height: 1080 });
    expect(planVideo({ width: 301, height: 199 }, 10_000, true, 100 * MB)).toMatchObject({ width: 302, height: 200, videoBits: 600_000 });
    expect(planVideo({ width: 1001, height: 777 }, 10_000, false, 100 * MB)).toMatchObject({ width: 928, height: 720, audioBits: 0 });
  });

  it("should take less after one that came out too large", () => {
    const first = planVideo(upright, 40_000, true, 25 * MB)!;
    expect(planVideo(upright, 40_000, true, 25 * MB, 0.8)!.videoBits).toBeLessThan(first.videoBits);
  });
});
