import { describe, expect, it, vi } from "vitest";
import { EffectLoadMeter } from "./effectLoadMeter";

/** Feeds `seconds` of processed frames; `delivered` is the camera's own rate where the browser counts it. */
function run(meter: EffectLoadMeter, { from = 0, seconds, fps, cost, delivered }: {
  from?: number; seconds: number; fps: number; cost: number; delivered?: number;
}) {
  for (let i = 0; i <= seconds * fps; i++) {
    const now = from + (i * 1000) / fps;
    meter.frame(cost, now, delivered === undefined ? undefined : Math.round((now / 1000) * delivered));
  }
}

describe("EffectLoadMeter", () => {
  it("should stay quiet when the frames are cheap", () => {
    const onSlow = vi.fn();
    run(new EffectLoadMeter(0, onSlow), { seconds: 60, fps: 30, cost: 8, delivered: 30 });
    expect(onSlow).not.toHaveBeenCalled();
  });

  it("should tell once with the average when the thread is mostly busy", () => {
    const onSlow = vi.fn();
    run(new EffectLoadMeter(0, onSlow), { seconds: 60, fps: 15, cost: 60 });
    expect(onSlow).toHaveBeenCalledExactlyOnceWith(60);
  });

  it("should tell when a starved graphics card drops the camera's frames", () => {
    const onSlow = vi.fn();
    run(new EffectLoadMeter(0, onSlow), { seconds: 20, fps: 6, cost: 5, delivered: 30 });
    expect(onSlow).toHaveBeenCalledOnce();
  });

  it("should not blame the device when the camera itself is slow in the dark", () => {
    const onSlow = vi.fn();
    run(new EffectLoadMeter(0, onSlow), { seconds: 60, fps: 8, cost: 12, delivered: 8 });
    expect(onSlow).not.toHaveBeenCalled();
  });

  it("should ignore the slow first frames", () => {
    const onSlow = vi.fn();
    const meter = new EffectLoadMeter(0, onSlow);
    run(meter, { seconds: 2, fps: 5, cost: 190 });
    run(meter, { from: 3_100, seconds: 30, fps: 30, cost: 8 });
    expect(onSlow).not.toHaveBeenCalled();
  });

  it("should ignore a window the computer slept through", () => {
    const onSlow = vi.fn();
    const meter = new EffectLoadMeter(0, onSlow);
    run(meter, { from: 4_000, seconds: 2, fps: 30, cost: 8, delivered: 30 });
    meter.frame(8, 600_000, 18_000);
    expect(onSlow).not.toHaveBeenCalled();
  });
});
