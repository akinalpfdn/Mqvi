/**
 * Restarts a running share at a new quality, in place: the same source, and the store never showing
 * the share as stopped (viewers and the channel's sharing icon follow that flag). Electron only — a
 * browser re-opens its source picker on any restart, so on the web the quality picker is locked
 * while sharing instead.
 */
import type { NativeEngine } from "./publishEngine";

export type ShareRestartDeps = {
  state: () => {
    pickedShareSourceId: string | null;
    isNativeCapturing: boolean;
    nativeCapture: { engine: NativeEngine } | null;
    isStreaming: boolean;
  };
  isBrowserSharePublished: () => boolean;
  stopBrowserShare: () => Promise<void>;
  /** Publishes the browser share at the current quality. */
  publishBrowserShare: () => Promise<void>;
  /** An asked-for stop of the helper: main does not report it as the helper dying. */
  stopHelper: () => Promise<void>;
  startNativeCapture: (sourceId: string, engine: NativeEngine) => Promise<{ ok: boolean }>;
  /** Marks the share stopped in the store. */
  stopNativeCapture: () => void;
  /** Makes the next getDisplayMedia skip the picker and take this source. */
  prePickSource: (sourceId: string) => Promise<void>;
  onNativeRestartFailed: (engine: NativeEngine) => void;
};

export async function restartShareAtQuality(deps: ShareRestartDeps): Promise<void> {
  const state = deps.state();
  const sourceId = state.pickedShareSourceId;
  if (!sourceId) return;

  if (state.isNativeCapturing && state.nativeCapture) {
    const { engine } = state.nativeCapture;
    await deps.stopHelper();
    const result = await deps.startNativeCapture(sourceId, engine);
    if (!result.ok) {
      deps.stopNativeCapture();
      deps.onNativeRestartFailed(engine);
    }
    return;
  }

  if (state.isStreaming && deps.isBrowserSharePublished()) {
    await deps.prePickSource(sourceId);
    await deps.stopBrowserShare();
    await deps.publishBrowserShare();
  }
}
