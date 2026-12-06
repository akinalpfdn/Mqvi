/**
 * A live, unmuted mic that delivers exact digital zeros is a dead capture: a real mic never does,
 * even in a quiet room (-80 to -120 dB measured), and a muted one is disabled and not judged.
 *
 * Measured on macOS with Galaxy Buds2 Pro (2026-12-06): taking the buds out of the ears turns the
 * open capture to zeros, and putting them back does not bring it back — no device change, no track
 * event, the capture stays at zeros. A new capture of the same device has sound at once, but only
 * once the buds are back in: opened while they are out, it is zeros too. With no signal for the
 * moment they go back in, the capture is reopened every few seconds for as long as it stays dead.
 * The first second of a Bluetooth mic entering its mic mode is zeros too, so one sample is not enough.
 */

/** How often the capture is sampled. */
export const SILENT_CHECK_MS = 1_000;
/** Zero samples in a row before the capture is reopened. */
export const SILENT_SAMPLES_BEFORE_RESTART = 2;
/** Least time between two reopens: how long a headset put back in waits for its mic at most. */
export const SILENT_RETRY_MS = 5_000;

export type CaptureSample = "zero" | "signal" | "unknown";

/** Decides, sample by sample, when a capture has been dead long enough to reopen. */
export class SilentCaptureWatch {
  private streak = 0;
  private captureId: string | undefined;
  private lastRestart: number | undefined;

  /** Feeds one sample of captureId; returns true when it should be reopened now. */
  observe(captureId: string, sample: CaptureSample, now: number): boolean {
    if (captureId !== this.captureId) {
      this.captureId = captureId;
      this.streak = 0;
    }
    if (sample !== "zero") {
      this.streak = 0;
      return false;
    }
    this.streak += 1;
    if (this.streak < SILENT_SAMPLES_BEFORE_RESTART) return false;
    if (this.lastRestart !== undefined && now - this.lastRestart < SILENT_RETRY_MS) return false;
    this.lastRestart = now;
    this.streak = 0;
    return true;
  }

  /** The mic is muted, idle or gone: zeros mean nothing until it is live again. */
  reset(): void {
    this.streak = 0;
  }
}

/** Whether a block of samples is exact digital silence. */
export function isDigitalSilence(samples: Float32Array): boolean {
  for (const v of samples) if (v !== 0) return false;
  return true;
}
