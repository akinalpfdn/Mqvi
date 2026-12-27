import { LocalVideoTrack } from "livekit-client";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { chosenEffect, whileChosen } from "./cameraChoice";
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

/** The chosen effect once it can start. Preparing changes nothing yet, so a choice given up meanwhile costs nothing. */
async function preparedChoice(signal: AbortSignal): Promise<CameraEffect> {
  for (;;) {
    const effect = chosenEffect();
    if (effect === "none" || signal.aborted) return effect;
    if (await whileChosen(effect, prepareCameraEffect(effect), signal)) return effect;
  }
}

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
  private session: CameraEffectSession | null = null;
  /** Ends the effect that starts or runs. */
  private effectAbort: AbortController | null = null;
  private readonly ended = new AbortController();
  private matching = false;
  private opened = false;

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
    await preparedChoice(options.signal);
    if (!wanted()) return null;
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
    if (feed.ended.signal.aborted) throw new Error("the camera ended while it was opening");
    feed.opened = true;
    return feed;
  }

  stop() {
    if (this.ended.signal.aborted) return;
    this.ended.abort();
    this.unsubscribe();
    this.raw.removeEventListener("ended", this.handleEnded);
    this.effectAbort?.abort();
    this.track.stop();
  }

  private handleEnded = () => {
    if (this.opened) this.options.onEnded();
    else this.stop();
  };

  private followChoice() {
    this.matchChoice().catch((error: unknown) => {
      if (this.ended.signal.aborted) return;
      this.options.onEffectFailed(error instanceof CameraEffectError ? error : new CameraEffectError("failed", error));
    });
  }

  /** One change at a time. The loop reads the choice again, so the last one always wins. */
  private async matchChoice() {
    if (this.matching) return;
    this.matching = true;
    try {
      while (chosenEffect() !== this.effect) {
        const effect = await preparedChoice(this.ended.signal);
        if (this.ended.signal.aborted) return;
        try {
          await this.apply(effect);
        } catch (error) {
          // How far it got is not known. Taking it off is the only choice that is still safe.
          if (this.ended.signal.aborted || chosenEffect() !== "none") throw error;
        }
        this.effect = effect;
      }
    } finally {
      this.matching = false;
    }
  }

  private async apply(effect: CameraEffect) {
    if (effect === this.effect) return;
    if (effect === "none") {
      this.effectAbort?.abort();
      this.session = null;
      await this.track.stopProcessor();
      return;
    }
    if (this.session) return this.session.switchTo(effect);
    const abort = new AbortController();
    this.effectAbort = abort;
    try {
      this.session = await CameraEffectSession.start({
        track: this.track,
        raw: this.raw,
        effect,
        signal: abort.signal,
        onFailed: (error) => this.options.onEffectFailed(error),
        onSlow: (averageMs) => this.options.onEffectSlow(averageMs),
      });
    } catch (error) {
      abort.abort();
      throw error;
    }
  }
}
