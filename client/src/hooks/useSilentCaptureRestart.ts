/**
 * Reopens the call's mic when its raw capture is live, unmuted and delivering exact digital zeros,
 * a few times, then tells the user and offers a reopen by hand (see audio/silentCapture for why zeros
 * mean a dead capture, and when it is retried).
 * Desktop and browser only: measured on macOS; in the Android app the effect of an extra audio
 * context on its audio routing is not known (iOS calls do not run this code at all). Only where an
 * audio context can be opened without an output device (Chromium): elsewhere sampling the mic would
 * open one, on a Bluetooth headset too.
 */
import { useEffect } from "react";
import { ConnectionState, Track } from "livekit-client";
import type { LocalAudioTrack, LocalParticipant, Room } from "livekit-client";
import { SILENT_CHECK_MS, SilentCaptureWatch, isDigitalSilence } from "../audio/silentCapture";
import type { CaptureSample } from "../audio/silentCapture";
import { micTrace } from "../audio/micTrace";
import { isCapacitor } from "../utils/constants";
import { rawCaptureTrack } from "../audio/rawCapture";
import { useMicSilenceStore } from "../stores/micSilenceStore";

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

export function useSilentCaptureRestart(room: Room, localParticipant: LocalParticipant): void {
  useEffect(() => {
    if (isCapacitor() || typeof AudioContext === "undefined" || !("setSinkId" in AudioContext.prototype)) return;
    const watch = new SilentCaptureWatch();
    const sampler = new CaptureSampler();
    const { setSilent, setReconnect } = useMicSilenceStore.getState();
    let restarting = false;
    // LiveKit stops the old capture before it asks for the new one: a reopen that fails leaves the
    // mic stopped, and it is tried again like a silent one.
    let failedCapture: MediaStreamTrack | null = null;

    const micTrack = () => localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;

    function reopen(track: LocalAudioTrack, capture: MediaStreamTrack, reason: string) {
      restarting = true;
      micTrace("silent_capture_restart", { capture: capture.label, reason });
      // Same constraints: the chosen device (exact) and the call's processing.
      track
        .restartTrack()
        .then(() => {
          failedCapture = null;
          micTrace("silent_capture_restarted", { capture: rawCaptureTrack(track)?.label });
        })
        .catch((err: unknown) => {
          failedCapture = capture;
          micTrace("silent_capture_restart_error", { error: String(err) });
          console.error("[useSilentCaptureRestart] Failed to reopen a silent mic:", err);
        })
        .finally(() => {
          restarting = false;
        });
    }

    const timer = setInterval(() => {
      if (restarting || room.state !== ConnectionState.Connected) return;
      const track = micTrack();
      const capture = track ? rawCaptureTrack(track) : undefined;
      const stoppedByUs = capture !== undefined && capture === failedCapture && capture.readyState === "ended";
      // Muted or push-to-talk idle, the capture is disabled and its zeros mean nothing. Muted by the
      // OS (screen lock, macOS input level 0), a reopen cannot help; the headset taken out is not
      // reported as muted (both measured).
      if (!track || !capture || track.isMuted || !capture.enabled || capture.muted || (capture.readyState !== "live" && !stoppedByUs)) {
        watch.reset();
        setSilent(false);
        return;
      }
      const sample = stoppedByUs ? "zero" : sampler.sample(capture);
      const decision = watch.observe(capture.id, sample, Date.now());
      setSilent(decision.isSilent);
      if (decision.reopen) reopen(track, capture, stoppedByUs ? "after_failure" : "silent");
    }, SILENT_CHECK_MS);

    // The user's own try: the silence starts over, and the mic is reopened at once.
    setReconnect(() => {
      const track = micTrack();
      const capture = track ? rawCaptureTrack(track) : undefined;
      if (restarting || !track || !capture) return;
      watch.reset();
      setSilent(false);
      reopen(track, capture, "by_hand");
    });

    return () => {
      clearInterval(timer);
      sampler.close();
      setSilent(false);
      setReconnect(null);
    };
  }, [room, localParticipant]);
}
