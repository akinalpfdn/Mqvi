/**
 * When a dead capture is reopened. Measured on macOS (2026-12-05/06): a headset taken out of the ears
 * leaves its open capture at exact zeros even after it is put back, a new capture then has sound; a
 * real mic never gives exact zeros, a quiet room is -80 to -120 dB; the first second of a Bluetooth
 * mic entering its mic mode is zeros too.
 */
import { describe, it, expect } from "vitest";
import {
  SilentCaptureWatch,
  SILENT_CHECK_MS,
  SILENT_RETRY_MS,
  isDigitalSilence,
} from "./silentCapture";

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

    expect(watch.observe("c1", "zero", 0)).toBe(false);
    expect(watch.observe("c1", "signal", 1_000)).toBe(false);
    expect(watch.observe("c1", "zero", 2_000)).toBe(false);
  });

  it("should reopen a capture that stays at zeros", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);

    expect(watch.observe("c1", "zero", 2_000)).toBe(true);
  });

  it("should not count samples it could not take", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);
    expect(watch.observe("c1", "unknown", 2_000)).toBe(false);
    expect(watch.observe("c1", "zero", 4_000)).toBe(false);
  });

  it("should start over for a new capture", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);

    expect(watch.observe("c2", "zero", 2_000)).toBe(false);
  });

  it("should start over after the mic was muted", () => {
    const watch = new SilentCaptureWatch();

    watch.observe("c1", "zero", 0);
    watch.reset();

    expect(watch.observe("c1", "zero", 2_000)).toBe(false);
  });

  // Out of the ears, every reopen is zeros too; the one after they go back in must still come.
  it("should keep reopening a dead capture, no sooner than the retry gap", () => {
    const watch = new SilentCaptureWatch();
    const reopenedAt: number[] = [];
    let capture = 0;
    for (let t = 0; t <= 60_000; t += SILENT_CHECK_MS) {
      if (watch.observe(`c${capture}`, "zero", t)) {
        reopenedAt.push(t);
        capture += 1;
      }
    }

    expect(reopenedAt.length).toBeGreaterThan(10);
    for (let i = 1; i < reopenedAt.length; i++) expect(reopenedAt[i] - reopenedAt[i - 1]).toBeGreaterThanOrEqual(SILENT_RETRY_MS);
  });

  it("should reopen within the retry gap of the last try once it is still dead", () => {
    const watch = new SilentCaptureWatch();
    watch.observe("c1", "zero", 0);
    expect(watch.observe("c1", "zero", 1_000)).toBe(true);

    watch.observe("c2", "zero", 2_000);
    expect(watch.observe("c2", "zero", 3_000)).toBe(false);
    watch.observe("c2", "zero", 1_000 + SILENT_RETRY_MS - 1);

    expect(watch.observe("c2", "zero", 1_000 + SILENT_RETRY_MS)).toBe(true);
  });
});
