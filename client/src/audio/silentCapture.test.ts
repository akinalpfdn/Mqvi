/**
 * When a dead capture is reopened, and when the user is told. Measured on macOS (2026-12-05/06): a
 * headset taken out of the ears leaves its open capture at exact zeros even after it is put back, and
 * a new capture then has sound; a real mic never gives exact zeros, a quiet room is -80 to -120 dB;
 * the first second of a Bluetooth mic entering its mic mode is zeros too.
 */
import { describe, it, expect } from "vitest";
import {
  SilentCaptureWatch,
  SILENT_CHECK_MS,
  SILENT_MAX_RESTARTS,
  SILENT_RECOVERED_SAMPLES,
  isDigitalSilence,
} from "./silentCapture";
import type { CaptureSample } from "./silentCapture";

/** Feeds the watch one sample per second; a reopen gives a new capture, as LiveKit's restart does. */
function run(watch: SilentCaptureWatch, seconds: number, sample: CaptureSample | ((t: number) => CaptureSample), start = 0) {
  const reopenedAt: number[] = [];
  let isSilent = false;
  let capture = start;
  for (let t = start * 1_000; t < (start + seconds) * 1_000; t += SILENT_CHECK_MS) {
    const decision = watch.observe(`c${capture}`, typeof sample === "function" ? sample(t) : sample, t);
    isSilent = decision.isSilent;
    if (decision.reopen) {
      reopenedAt.push(t);
      capture += 1;
    }
  }
  return { reopenedAt, isSilent };
}

describe("isDigitalSilence", () => {
  it("should call only exact zeros silence, not a quiet room", () => {
    expect(isDigitalSilence(new Float32Array(16))).toBe(true);
    const quietRoom = new Float32Array(16).fill(0.000001); // about -120 dB
    expect(isDigitalSilence(quietRoom)).toBe(false);
  });
});

describe("SilentCaptureWatch", () => {
  it("should not reopen a mic for the zeros of a headset entering its mic mode", () => {
    const watch = new SilentCaptureWatch();

    expect(watch.observe("c1", "zero", 0).reopen).toBe(false);
    expect(watch.observe("c1", "signal", 1_000).reopen).toBe(false);
    expect(watch.observe("c1", "zero", 2_000).reopen).toBe(false);
  });

  it("should reopen a capture that stays at zeros", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);

    expect(watch.observe("c1", "zero", 1_000).reopen).toBe(true);
  });

  it("should not count samples it could not take", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);
    expect(watch.observe("c1", "unknown", 1_000).reopen).toBe(false);
    expect(watch.observe("c1", "zero", 2_000).reopen).toBe(false);
  });

  it("should start over after the mic was muted", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);
    watch.reset();

    expect(watch.observe("c1", "zero", 1_000).reopen).toBe(false);
  });

  // No endless loop on a platform it was not measured on: a few reopens, then the user is told.
  it("should reopen a few times, further apart, then stop and tell the user", () => {
    const watch = new SilentCaptureWatch();

    const { reopenedAt, isSilent } = run(watch, 120, "zero");

    expect(reopenedAt).toHaveLength(SILENT_MAX_RESTARTS);
    expect(reopenedAt[1] - reopenedAt[0]).toBeGreaterThanOrEqual(5_000);
    expect(reopenedAt[2] - reopenedAt[1]).toBeGreaterThanOrEqual(10_000);
    expect(reopenedAt.at(-1)).toBeLessThan(20_000);
    expect(isSilent).toBe(true);
  });

  // Measured with the buds out (2026-12-07): each reopened capture gives a sample or two of faint
  // sound, then zeros. Taken for the mic coming back, that reopened it every nine seconds for good.
  it("should not take a reopened capture's first moments of sound for the mic coming back", () => {
    const watch = new SilentCaptureWatch();
    let capture = 0;
    let since = 0;
    const reopenedAt: number[] = [];
    let isSilent = false;
    for (let t = 0; t < 180_000; t += SILENT_CHECK_MS) {
      const sample: CaptureSample = capture > 0 && t - since === SILENT_CHECK_MS ? "signal" : "zero";
      const decision = watch.observe(`c${capture}`, sample, t);
      isSilent = decision.isSilent;
      if (decision.reopen) {
        reopenedAt.push(t);
        capture += 1;
        since = t;
      }
    }

    expect(reopenedAt).toHaveLength(SILENT_MAX_RESTARTS);
    expect(isSilent).toBe(true);
  });

  it("should start the reopens over once the mic has had sound for a while", () => {
    const watch = new SilentCaptureWatch();
    run(watch, 60, "zero");
    for (let i = 0; i < SILENT_RECOVERED_SAMPLES; i++) watch.observe("back", "signal", 100_000 + i * 1_000);

    expect(run(watch, 5, "zero", 200).reopenedAt).toHaveLength(1);
  });

  it("should not tell the user while reopens are left", () => {
    const watch = new SilentCaptureWatch();

    expect(run(watch, 10, "zero").isSilent).toBe(false);
  });

  it("should try again after the user mutes and unmutes", () => {
    const watch = new SilentCaptureWatch();
    run(watch, 60, "zero");

    watch.reset();

    expect(run(watch, 5, "zero", 100).reopenedAt).toHaveLength(1);
  });

  it("should stop telling the user once the mic has sound", () => {
    const watch = new SilentCaptureWatch();
    run(watch, 60, "zero");

    expect(watch.observe("c9", "signal", 61_000).isSilent).toBe(false);
  });

  // A virtual mic or a hardware mute: zeros that end by themselves are not a dead capture. The first
  // silence is reopened (nothing tells them apart yet); once the capture comes back by itself after a
  // run of zeros, its later silences are left alone.
  it("should leave a capture alone once it came back by itself after a run of zeros", () => {
    const watch = new SilentCaptureWatch();
    const speaksAt5s = (t: number): CaptureSample => (t === 5_000 ? "signal" : "zero");

    const { reopenedAt, isSilent } = run(watch, 120, speaksAt5s);

    expect(reopenedAt).toEqual([1_000]);
    expect(isSilent).toBe(false);
  });

  it("should still reopen a headset whose first second was zeros", () => {
    const watch = new SilentCaptureWatch();
    watch.observe("buds", "zero", 0);
    watch.observe("buds", "signal", 1_000);

    watch.observe("buds", "zero", 2_000);

    expect(watch.observe("buds", "zero", 3_000).reopen).toBe(true);
  });
});

it("remembers a gate across captures of the same input but still repairs a different mic", () => {
  const watch = new SilentCaptureWatch();
  watch.observe("initial", "zero", 0, "usb");
  expect(watch.observe("initial", "zero", 1000, "usb").reopen).toBe(true);
  for (let i = 2; i < 5; ++i) watch.observe("a", "zero", i * 1000, "usb");
  watch.observe("a", "signal", 5000, "usb");
  watch.observe("b", "zero", 10000, "usb");
  expect(watch.observe("b", "zero", 11000, "usb").reopen).toBe(false);
  watch.observe("c", "zero", 20000, "buds");
  expect(watch.observe("c", "zero", 21000, "buds").reopen).toBe(true);
});

it("gives a newly selected mic its own recovery budget", () => {
  const watch = new SilentCaptureWatch();
  for (let i = 0; i < 22; ++i) watch.observe("a", "zero", i * 1000, "usb");
  expect(watch.observe("a", "zero", 22000, "usb").isSilent).toBe(true);
  expect(watch.observe("b", "zero", 23000, "headset").isSilent).toBe(false);
  expect(watch.observe("b", "zero", 24000, "headset").reopen).toBe(true);
});
