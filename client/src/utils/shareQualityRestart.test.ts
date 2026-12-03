/**
 * A share-quality change mid-share restarts the share in place on Electron: the same source, no
 * picker, and the store never showing the share as stopped — that flip is what viewers and the
 * channel's sharing icon follow.
 */
import { describe, it, expect, vi } from "vitest";
import { restartShareAtQuality, type ShareRestartDeps } from "./shareQualityRestart";

function deps(state: Partial<ReturnType<ShareRestartDeps["state"]>>, overrides: Partial<ShareRestartDeps> = {}) {
  const calls: string[] = [];
  const d: ShareRestartDeps = {
    state: () => ({
      pickedShareSourceId: "screen:1",
      isNativeCapturing: false,
      nativeCapture: null,
      isStreaming: false,
      ...state,
    }),
    isBrowserSharePublished: () => true,
    stopBrowserShare: vi.fn(async () => {
      calls.push("stopBrowserShare");
    }),
    publishBrowserShare: vi.fn(async () => {
      calls.push("publishBrowserShare");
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
    prePickSource: vi.fn(async (sourceId: string) => {
      calls.push(`prePickSource ${sourceId}`);
    }),
    onNativeRestartFailed: vi.fn(),
    ...overrides,
  };
  return { d, calls };
}

describe("restartShareAtQuality", () => {
  it("should restart the helper on the same source and engine without marking the share stopped", async () => {
    const { d, calls } = deps({ isNativeCapturing: true, nativeCapture: { engine: "smooth" } });

    await restartShareAtQuality(d);

    expect(calls).toEqual(["stopHelper", "startNativeCapture screen:1 smooth"]);
    expect(d.stopNativeCapture).not.toHaveBeenCalled();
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

  it("should restart a browser share on the same source without the picker", async () => {
    const { d, calls } = deps({ isStreaming: true });

    await restartShareAtQuality(d);

    expect(calls).toEqual(["prePickSource screen:1", "stopBrowserShare", "publishBrowserShare"]);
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
