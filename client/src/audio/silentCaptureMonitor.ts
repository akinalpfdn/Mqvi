/**
 * Watches a call's mic for a dead capture (live, unmuted, exact digital zeros), reopens it a few
 * times, then tells the user and offers a reopen by hand (see audio/silentCapture for why zeros mean
 * a dead capture, and when it is retried). The same for a voice channel and a DM call: each gives it
 * its mic through WatchedMic.
 *
 * Desktop and browser only: measured on macOS; in the Android app the effect of an extra audio
 * context on its audio routing is not known (iOS calls do not run this code at all). Only where an
 * audio context can be opened without an output device (Chromium): elsewhere sampling the mic would
 * open one, on a Bluetooth headset too.
 */
import { SILENT_CHECK_MS, SilentCaptureWatch, isDigitalSilence } from "./silentCapture";
import type { CaptureSample } from "./silentCapture";
import { micTrace } from "./micTrace";
import { isCapacitor } from "../utils/constants";
import { useMicSilenceStore } from "../stores/micSilenceStore";

/** A call's mic, as the monitor needs it. */
export interface WatchedMic {
  /** Whether the call is up: a mic is judged only then. */
  isActive(): boolean;
  /** The raw capture now, not a processor's output; undefined when there is none or it cannot be told. */
  capture(): MediaStreamTrack | undefined;
  /** Muted in the app (the capture may still be live). */
  isMuted(): boolean;
  /** Opens the mic again on the same device and processing; rejects when it could not. */
  reopen(): Promise<void>;
}

/** Samples one capture at a time, in a context that opens no output device. */
class CaptureSampler {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private sampled: MediaStreamTrack | null = null;
  private buffer = new Float32Array(2048);

  sample(capture: MediaStreamTrack): CaptureSample {
    try {
      if (!this.ctx) {
        // No sink: an output stream on a Bluetooth headset is not left to chance.
        this.ctx = new AudioContext({ sinkId: { type: "none" } } as AudioContextOptions);
      }
      if (this.ctx.state !== "running") {
        void this.ctx.resume();
        return "unknown";
      }
      if (this.sampled !== capture) {
        this.source?.disconnect();
        this.source = this.ctx.createMediaStreamSource(new MediaStream([capture]));
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = this.buffer.length;
        this.source.connect(this.analyser);
        this.sampled = capture;
        // A fresh source has filled nothing yet.
        return "unknown";
      }
      this.analyser?.getFloatTimeDomainData(this.buffer);
      return isDigitalSilence(this.buffer) ? "zero" : "signal";
    } catch {
      return "unknown";
    }
  }

  close(): void {
    this.source?.disconnect();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.sampled = null;
  }
}

/** Whether this platform runs the monitor at all (see the file comment). */
export function canWatchSilentCapture(): boolean {
  return !isCapacitor() && typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;
}

/** Starts watching mic; returns the stop. */
export function watchSilentCapture(mic: WatchedMic): () => void {
  if (!canWatchSilentCapture()) return () => {};
  const watch = new SilentCaptureWatch();
  const sampler = new CaptureSampler();
  const notice = useMicSilenceStore;
  let restarting = false;
  // A reopen that fails can leave the mic stopped (LiveKit stops the old capture before it asks for
  // the new one): it is tried again like a silent one.
  let failedCapture: MediaStreamTrack | null = null;

  function reopen(capture: MediaStreamTrack, reason: string) {
    restarting = true;
    micTrace("silent_capture_restart", { capture: capture.label, reason });
    mic
      .reopen()
      .then(() => {
        failedCapture = null;
        micTrace("silent_capture_restarted", { capture: mic.capture()?.label });
      })
      .catch((err: unknown) => {
        failedCapture = mic.capture() ?? capture;
        micTrace("silent_capture_restart_error", { error: String(err) });
        console.error("[silentCaptureMonitor] Failed to reopen a silent mic:", err);
      })
      .finally(() => {
        restarting = false;
      });
  }

  // The notice is shared: only the monitor that raised it clears it.
  function setSilent(isSilent: boolean) {
    if (isSilent || notice.getState().reconnect === reconnectByHand) notice.getState().setSilent(isSilent);
  }

  const timer = setInterval(() => {
    if (restarting || !mic.isActive()) return;
    const capture = mic.capture();
    const stoppedByUs = capture !== undefined && capture === failedCapture && capture.readyState === "ended";
    // Muted or push-to-talk idle, the capture is disabled and its zeros mean nothing. Muted by the OS
    // (screen lock, macOS input level 0), a reopen cannot help; a headset taken out of the ears is
    // not reported as muted (both measured).
    if (!capture || mic.isMuted() || !capture.enabled || capture.muted || (capture.readyState !== "live" && !stoppedByUs)) {
      watch.reset();
      setSilent(false);
      return;
    }
    const sample = stoppedByUs ? "zero" : sampler.sample(capture);
    // Chromium can report "default" for several different physical microphones.
    const settings = capture.getSettings?.();
    const id = settings?.deviceId;
    const input = id === "default" || id === "communications" ? settings?.groupId : id;
    const decision = watch.observe(capture.id, sample, Date.now(), input);
    if (decision.isSilent) notice.getState().setReconnect(reconnectByHand);
    setSilent(decision.isSilent);
    if (decision.reopen) reopen(capture, stoppedByUs ? "after_failure" : "silent");
  }, SILENT_CHECK_MS);

  // The user's own try: the silence starts over, and the mic is reopened at once.
  function reconnectByHand() {
    const capture = mic.capture();
    if (restarting || !capture) return;
    watch.reset();
    setSilent(false);
    reopen(capture, "by_hand");
  }
  notice.getState().setReconnect(reconnectByHand);

  return () => {
    clearInterval(timer);
    sampler.close();
    if (notice.getState().reconnect === reconnectByHand) {
      notice.getState().setSilent(false);
      notice.getState().setReconnect(null);
    }
  };
}
