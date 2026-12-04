/**
 * After LiveKit's own reconnect the mic is set back to what the user wants. The decision used to be
 * taken before the one-second wait, the wait was never cancelled, and a mic that did not come back
 * was only logged: a user who muted in that second was live, and a dead mic looked fine.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { restoreMicAfterReconnect } from "./micRestore";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A mic that turns on or off as asked, unless told to fail. */
function fakeMic(opts: { failOn?: boolean } = {}) {
  let enabled = false;
  return {
    setEnabled: vi.fn(async (on: boolean) => {
      if (on && opts.failOn) throw new Error("device busy");
      enabled = on;
    }),
    isEnabled: () => enabled,
  };
}

describe("restoreMicAfterReconnect", () => {
  it("should follow a mute pressed while it waits", async () => {
    const mic = fakeMic();
    let wantOn = true;
    restoreMicAfterReconnect({ wanted: () => wantOn, ...mic, onGaveUp: vi.fn() });

    wantOn = false; // the user mutes within the second
    await vi.advanceTimersByTimeAsync(1_000);

    expect(mic.setEnabled).toHaveBeenLastCalledWith(false);
    expect(mic.isEnabled()).toBe(false);
  });

  it("should do nothing once cancelled", async () => {
    const mic = fakeMic();
    const cancel = restoreMicAfterReconnect({ wanted: () => true, ...mic, onGaveUp: vi.fn() });

    cancel();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(mic.setEnabled).not.toHaveBeenCalled();
  });

  it("should turn the mic back on and say nothing when it comes back", async () => {
    const mic = fakeMic();
    const onGaveUp = vi.fn();
    restoreMicAfterReconnect({ wanted: () => true, ...mic, onGaveUp });

    await vi.advanceTimersByTimeAsync(3_000);

    expect(mic.isEnabled()).toBe(true);
    expect(onGaveUp).not.toHaveBeenCalled();
  });

  it("should try once more, then tell the user, when the mic does not come back", async () => {
    const mic = fakeMic({ failOn: true });
    const onGaveUp = vi.fn();
    restoreMicAfterReconnect({ wanted: () => true, ...mic, onGaveUp });

    await vi.advanceTimersByTimeAsync(3_000);

    expect(mic.setEnabled).toHaveBeenCalledTimes(2);
    expect(onGaveUp).toHaveBeenCalledTimes(1);
  });

  it("should not tell the user when they muted before the retry", async () => {
    const mic = fakeMic({ failOn: true });
    const onGaveUp = vi.fn();
    let wantOn = true;
    restoreMicAfterReconnect({ wanted: () => wantOn, ...mic, onGaveUp });

    await vi.advanceTimersByTimeAsync(1_000);
    wantOn = false;
    await vi.advanceTimersByTimeAsync(2_000);

    expect(onGaveUp).not.toHaveBeenCalled();
  });
});
