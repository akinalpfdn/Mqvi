/**
 * A share-quality change mid-share restarts the share in place on Electron: the same source, no
 * picker, and the store never showing the share as stopped. A stop, or the call ending, while the
 * restart runs must win; restarts asked for in a row must not run over each other. How the restart
 * meets VoiceStateManager's LiveKit handlers is in VoiceStateManager.shareRestart.test.tsx.
 */
import { describe, it, expect, vi } from "vitest";
import { restartShareAtQuality, createShareRestartQueue, type ShareRestartDeps } from "./shareQualityRestart";

type ShareState = ReturnType<ShareRestartDeps["state"]>;

function deps(initial: Partial<ShareState>, overrides: Partial<ShareRestartDeps> = {}) {
  const calls: string[] = [];
  const state: ShareState = {
    pickedShareSourceId: "screen:1",
    isNativeCapturing: false,
    nativeCapture: null,
    isStreaming: false,
    ...initial,
  };
  const d: ShareRestartDeps = {
    state: () => state,
    isBrowserSharePublished: () => true,
    stopBrowserShare: vi.fn(async () => {
      calls.push("stopBrowserShare");
    }),
    publishBrowserShare: vi.fn(async () => {
      calls.push("publishBrowserShare");
    }),
    setRestarting: vi.fn((on: boolean) => {
      calls.push(`restarting ${on}`);
    }),
    endBrowserShare: vi.fn(() => {
      calls.push("endBrowserShare");
    }),
    stopHelper: vi.fn(async () => {
      calls.push("stopHelper");
    }),
    startNativeCapture: vi.fn(async (sourceId: string, engine: string) => {
      calls.push(`startNativeCapture ${sourceId} ${engine}`);
      return { ok: true };
    }),
    stopNativeCapture: vi.fn(() => {
      calls.push("stopNativeCapture");
    }),
    prePickSource: vi.fn(async (sourceId: string | null) => {
      calls.push(`prePickSource ${sourceId}`);
    }),
    onNativeRestartFailed: vi.fn(),
    ...overrides,
  };
  return { d, calls, state };
}

describe("restartShareAtQuality — helper", () => {
  it("should restart the helper on the same source and engine without marking the share stopped", async () => {
    const { d, calls } = deps({ isNativeCapturing: true, nativeCapture: { engine: "smooth" } });

    await restartShareAtQuality(d);

    expect(calls).toEqual(["stopHelper", "startNativeCapture screen:1 smooth"]);
  });

  it("should end the share and say so when the helper does not come back", async () => {
    const { d } = deps(
      { isNativeCapturing: true, nativeCapture: { engine: "sharp_hdr" } },
      { startNativeCapture: vi.fn(async () => ({ ok: false })) }
    );

    await restartShareAtQuality(d);

    expect(d.stopNativeCapture).toHaveBeenCalledTimes(1);
    expect(d.onNativeRestartFailed).toHaveBeenCalledWith("sharp_hdr");
  });

  // The helper start saw a stop or the call ending go by: that stop already ended the share.
  it("should neither stop the share again nor warn when the helper start was cancelled", async () => {
    const { d } = deps(
      { isNativeCapturing: true, nativeCapture: { engine: "smooth" } },
      { startNativeCapture: vi.fn(async () => ({ ok: false, cancelled: true })) }
    );

    await restartShareAtQuality(d);

    expect(d.stopNativeCapture).not.toHaveBeenCalled();
    expect(d.onNativeRestartFailed).not.toHaveBeenCalled();
  });

  it("should not bring the helper back when the share was stopped while it went down", async () => {
    const { d, state } = deps({ isNativeCapturing: true, nativeCapture: { engine: "smooth" } });
    d.stopHelper = vi.fn(async () => {
      state.isNativeCapturing = false; // the user's stop lands here
    });

    await restartShareAtQuality(d);

    expect(d.startNativeCapture).not.toHaveBeenCalled();
  });
});

describe("restartShareAtQuality — browser", () => {
  it("should republish the video on the same source without the picker, flagged as a restart", async () => {
    const { d, calls } = deps({ isStreaming: true });

    await restartShareAtQuality(d);

    expect(calls).toEqual([
      "restarting true",
      "prePickSource screen:1",
      "stopBrowserShare",
      "publishBrowserShare",
      "restarting false",
    ]);
  });

  it("should not publish again, and clear the picked source, when the share was stopped meanwhile", async () => {
    const { d, calls, state } = deps({ isStreaming: true });
    d.stopBrowserShare = vi.fn(async () => {
      calls.push("stopBrowserShare");
      state.isStreaming = false;
    });

    await restartShareAtQuality(d);

    expect(d.publishBrowserShare).not.toHaveBeenCalled();
    expect(calls).toContain("prePickSource null");
  });

  it("should take down a track published after the share was stopped", async () => {
    const { d, state } = deps({ isStreaming: true });
    d.publishBrowserShare = vi.fn(async () => {
      state.isStreaming = false; // stopped while the new track was coming up
    });

    await restartShareAtQuality(d);

    expect(d.stopBrowserShare).toHaveBeenCalledTimes(2);
  });

  it("should end the share and clear the restart flag when the new track cannot be published", async () => {
    const { d, calls } = deps(
      { isStreaming: true },
      { publishBrowserShare: vi.fn(async () => Promise.reject(new Error("NotReadableError"))) }
    );

    await expect(restartShareAtQuality(d)).rejects.toThrow("NotReadableError");

    expect(d.endBrowserShare).toHaveBeenCalledTimes(1);
    expect(calls[calls.length - 1]).toBe("restarting false");
  });

  it("should do nothing without a known source", async () => {
    const { d, calls } = deps({ isStreaming: true, pickedShareSourceId: null });

    await restartShareAtQuality(d);

    expect(calls).toEqual([]);
  });

  it("should do nothing when nothing is being shared", async () => {
    const { d, calls } = deps({}, { isBrowserSharePublished: () => false });

    await restartShareAtQuality(d);

    expect(calls).toEqual([]);
  });
});

describe("createShareRestartQueue", () => {
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  it("should not start a restart until the one running has finished", async () => {
    const queue = createShareRestartQueue(vi.fn());
    const first = gate();
    const order: string[] = [];

    void queue.request(async () => {
      order.push("first start");
      await first.opened;
      order.push("first end");
    });
    await Promise.resolve(); // the first is running
    const second = queue.request(async () => {
      order.push("second");
    });
    first.open();
    await second;

    expect(order).toEqual(["first start", "first end", "second"]);
  });

  it("should run only the last of several restarts asked for while one runs", async () => {
    const queue = createShareRestartQueue(vi.fn());
    const first = gate();
    const ran: string[] = [];

    void queue.request(async () => {
      ran.push("1");
      await first.opened;
    });
    await Promise.resolve();
    void queue.request(async () => {
      ran.push("2");
    });
    const last = queue.request(async () => {
      ran.push("3");
    });
    first.open();
    await last;

    expect(ran).toEqual(["1", "3"]);
  });

  it("should keep running restarts after one fails", async () => {
    const onError = vi.fn();
    const queue = createShareRestartQueue(onError);
    const ran = vi.fn();

    await queue.request(async () => {
      throw new Error("boom");
    });
    await queue.request(async () => ran());

    expect(onError).toHaveBeenCalledTimes(1);
    expect(ran).toHaveBeenCalledTimes(1);
  });
});
