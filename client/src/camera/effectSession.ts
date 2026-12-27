import type { BackgroundProcessorWrapper, SwitchBackgroundProcessorOptions } from "@livekit/track-processors";
import type { LocalVideoTrack } from "livekit-client";
import type { ActiveCameraEffect } from "./cameraEffects";
import { effectAssetBase, loadEffectImage, loadEffectRuntime, MODEL_FILE } from "./effectAssets";
import { EffectLoadMeter } from "./effectLoadMeter";
import { cameraEffectBlocker, type EffectBlocker } from "./effectSupport";
import { createGuardedProcessor } from "./guardedProcessor";

const START_TIMEOUT_MS = 30_000;
const FIRST_FRAME_TIMEOUT_MS = 10_000;
const FRAME_CHECK_MS = 2_000;
/** Counted in checks, not time: a sleeping computer runs none. */
const SILENT_CHECKS = 5;
/** The same patience as the phones have with a model that keeps failing. */
const REFUSED_MS = 3_000;

/** The effect cannot run or stopped running. The camera must not go on without it. */
export class CameraEffectError extends Error {
  readonly reason: EffectBlocker | "failed";
  constructor(reason: EffectBlocker | "failed", cause?: unknown) {
    super(`camera effect: ${reason}`, { cause });
    this.reason = reason;
  }
}

/** Everything that can be refused or downloaded, so that it happens before the camera light turns on. */
export async function prepareCameraEffect(effect: ActiveCameraEffect) {
  const blocker = cameraEffectBlocker();
  if (blocker) throw new CameraEffectError(blocker);
  try {
    const [library, image] = await Promise.all([loadEffectRuntime(), loadEffectImage(effect)]);
    return { library, image };
  } catch (error) {
    throw new CameraEffectError("failed", error);
  }
}

/**
 * The package cuts its kernel short: its default of 10 spreads by about 5 pixels and leaves the room
 * readable, 40 by about 22. More only widens the glow around the person.
 */
const BLUR_RADIUS = 40;

function modeFor(image: string | null): SwitchBackgroundProcessorOptions {
  return image ? { mode: "virtual-background", imagePath: image } : { mode: "background-blur", blurRadius: BLUR_RADIUS };
}

/** Rejects on the timeout or the abort, whichever comes first. The work itself cannot be cancelled. */
function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (reason: string) => () => {
      clearTimeout(timer);
      reject(new CameraEffectError("failed", reason));
    };
    const timer = setTimeout(stop("timed out"), ms);
    const aborted = stop("stopped");
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
    });
  });
}

// The runtime hands its loader over through a global, so two effects must not start at once.
let starting: Promise<unknown> = Promise.resolve();

export type EffectSessionOptions = {
  track: LocalVideoTrack;
  /** The camera's own track; the LiveKit track answers with the processed one. */
  raw: MediaStreamTrack;
  effect: ActiveCameraEffect;
  /** Aborted when the effect or its camera is over. */
  signal: AbortSignal;
  /** The picture stopped after the effect had started. */
  onFailed: (error: CameraEffectError) => void;
  onSlow: (averageMs: number) => void;
};

/** One running effect on one camera track. */
export class CameraEffectSession {
  private readonly processor: BackgroundProcessorWrapper;

  private constructor(processor: BackgroundProcessorWrapper) {
    this.processor = processor;
  }

  /**
   * Resolves once a processed frame has come out, so that nothing is published before it.
   */
  static async start({ track, raw, effect, signal, onFailed, onSlow }: EffectSessionOptions) {
    const { library, image } = await prepareCameraEffect(effect);
    const meter = new EffectLoadMeter(performance.now(), onSlow);
    let frames = 0;
    let firstFrame = () => {};
    const first = new Promise<void>((resolve) => { firstFrame = resolve; });
    const base = effectAssetBase();
    let refusedSince: number | null = null;
    let refuse = () => {};
    const processor = createGuardedProcessor(library, {
      background: image ? { imagePath: image } : { blurRadius: BLUR_RADIUS },
      assetPaths: { tasksVisionFileSet: base, modelAssetPath: `${base}/${MODEL_FILE}` },
      onFrame: (durationMs) => {
        if (signal.aborted) return;
        refusedSince = null;
        frames++;
        firstFrame();
        meter.frame(durationMs, performance.now(), deliveredFrames(raw));
      },
      onRefused: () => {
        const now = performance.now();
        refusedSince ??= now;
        if (now - refusedSince >= REFUSED_MS) refuse();
      },
    });
    const attached = starting.then(() => {
      if (signal.aborted) throw new CameraEffectError("failed", "stopped");
      const setUp = track.setProcessor(processor).catch((error) => {
        // LiveKit cleans up after a stopped track only; a failed start keeps its graphics context.
        if (!signal.aborted) processor.transformer.destroy().catch(() => {});
        throw error;
      });
      return within(setUp, START_TIMEOUT_MS, signal);
    });
    starting = attached.catch(() => {});
    try {
      await attached;
      await within(first, FIRST_FRAME_TIMEOUT_MS, signal);
      if (signal.aborted) throw new CameraEffectError("failed", "stopped");
    } catch (error) {
      throw error instanceof CameraEffectError ? error : new CameraEffectError("failed", error);
    }

    let seen = frames;
    let silent = 0;
    let failed = false;
    const fail = (reason: string) => {
      if (signal.aborted || failed) return;
      failed = true;
      clearInterval(watch);
      onFailed(new CameraEffectError("failed", reason));
    };
    refuse = () => fail("no person mask");
    // A failed pipeline does not end the track: viewers would be left with a frozen picture.
    const watch = setInterval(() => {
      silent = frames !== seen || raw.muted ? 0 : silent + 1;
      seen = frames;
      if (silent >= SILENT_CHECKS) fail("no frames");
    }, FRAME_CHECK_MS);
    const canvas = processor.canvas as EventTarget | undefined;
    canvas?.addEventListener("webglcontextlost", () => fail("graphics context lost"), { signal });
    signal.addEventListener("abort", () => clearInterval(watch), { once: true });
    return new CameraEffectSession(processor);
  }

  /** Changes the running effect. A new processor would put the bare camera on the wire in between. */
  async switchTo(effect: ActiveCameraEffect) {
    const { image } = await prepareCameraEffect(effect);
    await this.processor.switchTo(modeFor(image));
  }
}

/** Not in the DOM types yet, and absent in some browsers. */
function deliveredFrames(raw: MediaStreamTrack): number | undefined {
  return (raw as { stats?: { deliveredFrames?: number } }).stats?.deliveredFrames;
}
