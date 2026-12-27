import { LocalVideoTrack } from "livekit-client";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import type { CameraEffect } from "./cameraEffects";
import { CameraEffectError, CameraEffectSession, prepareCameraEffect } from "./effectSession";

export type CameraFeedOptions = {
  /** Empty for the default camera. */
  deviceId: string;
  /** Asked after every wait: a prompt or a download can outlive the room it was for. */
  isWanted: () => boolean;
  /** Stops a camera that is still opening. An opened one belongs to the caller. */
  signal: AbortSignal;
  /** The device went away. */
  onEnded: () => void;
  /** The chosen effect is no longer on the picture. The caller must stop the feed. */
  onEffectFailed: (error: CameraEffectError) => void;
  onEffectSlow: (averageMs: number) => void;
};

const chosenEffect = () => useCameraEffectStore.getState().effect;

/**
 * An open camera that always wears the chosen effect, for a room or for the preview. It is handed
 * out only with the effect on, and follows a later choice by itself.
 */
export class CameraFeed {
  readonly track: LocalVideoTrack;
  private readonly raw: MediaStreamTrack;
  private readonly options: CameraFeedOptions;
  private readonly unsubscribe: () => void;
  private effect: CameraEffect = "none";
  private session: { running: CameraEffectSession; abort: AbortController } | null = null;
  private starting: AbortController | null = null;
  private matching = false;
  private opened = false;
  private stopped = false;

  private constructor(raw: MediaStreamTrack, constraints: MediaTrackConstraints, options: CameraFeedOptions) {
    this.raw = raw;
    this.options = options;
    this.track = new LocalVideoTrack(raw, constraints);
    raw.addEventListener("ended", this.handleEnded);
    this.unsubscribe = useCameraEffectStore.subscribe((next, previous) => {
      if (this.opened && next.effect !== previous.effect) this.followChoice();
    });
  }

  /** Null when the camera is not wanted any more. Throws CameraEffectError when only the effect failed. */
  static async open(options: CameraFeedOptions): Promise<CameraFeed | null> {
    const wanted = () => !options.signal.aborted && options.isWanted();
    const effect = chosenEffect();
    if (effect !== "none") {
      await prepareCameraEffect(effect);
      if (!wanted()) return null;
    }
    const constraints: MediaTrackConstraints = {
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 30, max: 30 },
      ...(options.deviceId && { deviceId: { exact: options.deviceId } }),
    };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints });
    const [raw] = stream.getVideoTracks();
    if (!wanted()) {
      raw.stop();
      return null;
    }
    let feed: CameraFeed;
    try {
      feed = new CameraFeed(raw, constraints, options);
    } catch (error) {
      raw.stop();
      throw error;
    }
    const stop = () => feed.stop();
    options.signal.addEventListener("abort", stop, { once: true });
    try {
      await feed.matchChoice();
    } catch (error) {
      feed.stop();
      if (!wanted()) return null;
      throw error;
    } finally {
      options.signal.removeEventListener("abort", stop);
    }
    if (!wanted()) {
      feed.stop();
      return null;
    }
    if (feed.stopped) throw new Error("the camera ended while it was opening");
    feed.opened = true;
    return feed;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.unsubscribe();
    this.raw.removeEventListener("ended", this.handleEnded);
    this.starting?.abort();
    this.session?.abort.abort();
    this.track.stop();
  }

  private handleEnded = () => {
    if (this.opened) this.options.onEnded();
    else this.stop();
  };

  private followChoice() {
    this.matchChoice().catch((error: unknown) => {
      if (this.stopped) return;
      this.options.onEffectFailed(error instanceof CameraEffectError ? error : new CameraEffectError("failed", error));
    });
  }

  /** One change at a time; the loop reads the choice again, so the last one always wins. */
  private async matchChoice() {
    if (this.matching) return;
    this.matching = true;
    try {
      for (let effect = chosenEffect(); !this.stopped && effect !== this.effect; effect = chosenEffect()) {
        await this.apply(effect);
        this.effect = effect;
      }
    } finally {
      this.matching = false;
    }
  }

  private async apply(effect: CameraEffect) {
    if (effect === "none") {
      this.session?.abort.abort();
      this.session = null;
      await this.track.stopProcessor();
      return;
    }
    if (this.session) {
      await this.session.running.switchTo(effect);
      return;
    }
    const abort = new AbortController();
    this.starting = abort;
    try {
      const running = await CameraEffectSession.start({
        track: this.track,
        raw: this.raw,
        effect,
        signal: abort.signal,
        onFailed: (error) => this.options.onEffectFailed(error),
        onSlow: (averageMs) => this.options.onEffectSlow(averageMs),
      });
      this.session = { running, abort };
    } catch (error) {
      abort.abort();
      throw error;
    } finally {
      this.starting = null;
    }
  }
}
