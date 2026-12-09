import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const release = vi.hoisted(() => ({ promise: Promise.resolve() as Promise<void> }));
vi.mock("../utils/nativePlugins", () => ({ nativeVoiceReleased: () => release.promise }));

import { VOICE_RELEASE_WAIT_MS, waitForVoiceRelease } from "./voiceRelease";

describe("waitForVoiceRelease", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("should wait for native voice to let go of the mic", async () => {
    let letGo!: () => void;
    release.promise = new Promise((r) => (letGo = r));
    let done = false;
    void waitForVoiceRelease().then(() => (done = true));

    await vi.advanceTimersByTimeAsync(VOICE_RELEASE_WAIT_MS - 1);
    expect(done).toBe(false);
    letGo();
    await vi.advanceTimersByTimeAsync(0);

    expect(done).toBe(true);
  });

  it("should not keep a call waiting for a release that never comes", async () => {
    release.promise = new Promise(() => {});
    let done = false;
    void waitForVoiceRelease().then(() => (done = true));

    await vi.advanceTimersByTimeAsync(VOICE_RELEASE_WAIT_MS);

    expect(done).toBe(true);
  });
});
