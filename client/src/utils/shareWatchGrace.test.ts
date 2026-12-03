/**
 * A watched share that goes away while its streamer still shows as sharing is a restart: the watch
 * is kept until the share is back, and dropped if it never comes back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createShareWatchGrace } from "./shareWatchGrace";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function grace(stillSharing: boolean) {
  const dropWatch = vi.fn();
  const g = createShareWatchGrace({ isStillSharing: () => stillSharing, dropWatch, graceMs: 1_000 });
  return { g, dropWatch };
}

describe("createShareWatchGrace", () => {
  it("should drop the watch at once when the streamer no longer shows as sharing", () => {
    const { g, dropWatch } = grace(false);

    g.shareGone("bob");

    expect(dropWatch).toHaveBeenCalledWith("bob");
  });

  it("should keep the watch when the share comes back in time", () => {
    const { g, dropWatch } = grace(true);

    g.shareGone("bob");
    g.shareBack("bob");
    vi.advanceTimersByTime(5_000);

    expect(dropWatch).not.toHaveBeenCalled();
  });

  it("should drop the watch when the share never comes back", () => {
    const { g, dropWatch } = grace(true);

    g.shareGone("bob");
    vi.advanceTimersByTime(1_000);

    expect(dropWatch).toHaveBeenCalledWith("bob");
  });

  it("should drop nothing after it is disposed", () => {
    const { g, dropWatch } = grace(true);

    g.shareGone("bob");
    g.dispose();
    vi.advanceTimersByTime(5_000);

    expect(dropWatch).not.toHaveBeenCalled();
  });
});
