/**
 * Restarts a running share at a new quality, in place: the same source, and presence never saying
 * the share stopped — the server clears its viewers when it does. The helper keeps
 * isNativeCapturing up; the browser share has no track for a moment, so VoiceStateManager holds
 * presence up while `setRestarting` is on. Viewers still see the old track or helper go away; they
 * keep watching while presence says the share is on (shareWatchGrace.ts). Electron only — a browser
 * re-opens its source picker on any restart, so on the web the quality picker is locked while
 * sharing instead.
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
  /** Unpublishes the share's video only: Electron's share audio is a track of its own and stays. */
  stopBrowserShare: () => Promise<void>;
  /** Publishes the browser share at the current quality. */
  publishBrowserShare: () => Promise<void>;
  /** While set, the browser share going away is this restart's doing, not the share ending. */
  setRestarting: (restarting: boolean) => void;
  /** The browser share could not be brought back: marks it stopped. */
  endBrowserShare: () => void;
  /** An asked-for stop of the helper: main does not report it as the helper dying. */
  stopHelper: () => Promise<void>;
  startNativeCapture: (
    sourceId: string,
    engine: NativeEngine
  ) => Promise<{ ok: boolean; cancelled?: boolean }>;
  /** Marks the share stopped in the store. */
  stopNativeCapture: () => void;
  /** Makes the next getDisplayMedia skip the picker and take this source; null clears it. */
  prePickSource: (sourceId: string | null) => Promise<void>;
  onNativeRestartFailed: (engine: NativeEngine) => void;
};

export async function restartShareAtQuality(deps: ShareRestartDeps): Promise<void> {
  const state = deps.state();
  const sourceId = state.pickedShareSourceId;
  if (!sourceId) return;

  if (state.isNativeCapturing && state.nativeCapture) {
    const { engine } = state.nativeCapture;
    await deps.stopHelper();
    // Stopped by the user, or the call ended, while the helper went down.
    if (!deps.state().isNativeCapturing) return;
    const result = await deps.startNativeCapture(sourceId, engine);
    if (result.ok || result.cancelled) return;
    deps.stopNativeCapture();
    deps.onNativeRestartFailed(engine);
    return;
  }

  if (!state.isStreaming || !deps.isBrowserSharePublished()) return;

  deps.setRestarting(true);
  try {
    await deps.prePickSource(sourceId);
    await deps.stopBrowserShare();
    if (!deps.state().isStreaming) {
      await deps.prePickSource(null); // never consumed: a later share must show the picker
      return;
    }
    try {
      await deps.publishBrowserShare();
    } catch (err) {
      deps.endBrowserShare();
      throw err;
    }
    // Stopped while the new track was being published: it must not outlive the share.
    if (!deps.state().isStreaming) await deps.stopBrowserShare();
  } finally {
    deps.setRestarting(false);
  }
}

/**
 * Runs restarts one at a time. A restart asked for while one runs waits for it, and of several
 * waiting only the last runs: each reads the quality when it starts, so it applies the latest.
 */
export function createShareRestartQueue(onError: (err: unknown) => void) {
  let tail: Promise<void> = Promise.resolve();
  let latest = 0;
  return {
    request(run: () => Promise<void>): Promise<void> {
      const id = ++latest;
      tail = tail.then(() => (id === latest ? run() : undefined)).catch(onError);
      return tail;
    },
  };
}
