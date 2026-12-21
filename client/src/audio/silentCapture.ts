/**
 * A live, unmuted mic that delivers exact digital zeros is a dead capture: a real mic never does,
 * even in a quiet room (-80 to -120 dB measured), and a muted one is disabled and not judged.
 *
 * Measured on macOS with Galaxy Buds2 Pro (2026-12-06): taking the buds out of the ears turns the
 * open capture to zeros, and putting them back does not bring it back — no device change, no track
 * event; a new capture of the same device has sound at once. With no signal for the moment they go
 * back in, a dead capture is reopened a few times, then the user is told; muting or unmuting starts
 * over. The macOS input level at 0 is reported as an OS mute (measured), which is not judged at all.
 *
 * A capture reopened while the buds are out gives a little sound for a second or two, and once for
 * twelve, then zeros again (measured): only sound that lasts means the mic is back. Counting the
 * first moments as that reopened the mic every nine seconds without end.
 *
 * Not measured: hardware mute buttons, other systems' mutes, virtual mics that send zeros between
 * words. A capture that comes back by itself after a long run of zeros is one of those, not a dead
 * one — the Buds' never does — so it is neither reopened nor reported again. The first second of a
 * Bluetooth mic entering its mic mode is zeros too, so a short run proves nothing.
 */

/** How often the capture is sampled. */
export const SILENT_CHECK_MS = 1_000;
/** Zero samples in a row before the capture counts as dead. */
export const SILENT_SAMPLES_BEFORE_RESTART = 2;
/** Least time before each reopen after the first: reopens land about 2, 7 and 17 s into the silence. */
export const SILENT_RETRY_GAPS_MS = [5_000, 10_000] as const;
export const SILENT_MAX_RESTARTS = SILENT_RETRY_GAPS_MS.length + 1;
/** Samples of sound in a row that mean the mic is back, and the reopens start over. */
export const SILENT_RECOVERED_SAMPLES = 30;
/** Zeros a capture must have had before coming back counts as it coming back by itself. */
export const SILENT_SELF_RECOVERY_SAMPLES = 3;

export type CaptureSample = "zero" | "signal" | "unknown";

export type SilentCaptureDecision = {
  /** Reopen the capture now. */
  reopen: boolean;
  /** The reopens are used up and the mic is still dead: the user is told. */
  isSilent: boolean;
};

/** Decides, sample by sample, when a dead capture is reopened and when the user is told. */
export class SilentCaptureWatch {
  private streak = 0;
  private signalStreak = 0;
  private captureId: string | undefined;
  private input: string | undefined;
  private attempts = 0;
  private lastRestart: number | undefined;
  private silent = false;
  /** Remember a demonstrated gate across restarts of the same input in this call. */
  private recoversByItself = new Set<string>();

  /** Feeds one sample of captureId. */
  observe(captureId: string, sample: CaptureSample, now: number, deviceId?: string): SilentCaptureDecision {
    if (deviceId && this.input && this.input !== deviceId) this.reset();
    if (deviceId) this.input = deviceId;
    const source = deviceId || captureId;
    if (captureId !== this.captureId) {
      this.captureId = captureId;
      this.streak = 0;
      this.signalStreak = 0;
    }
    if (sample === "unknown") {
      this.streak = 0;
      this.signalStreak = 0;
      return this.decision(false);
    }
    if (sample === "signal") {
      if (this.streak >= SILENT_SELF_RECOVERY_SAMPLES) this.recoversByItself.add(source);
      this.streak = 0;
      this.signalStreak += 1;
      this.silent = false;
      if (this.signalStreak >= SILENT_RECOVERED_SAMPLES) this.attempts = 0;
      return this.decision(false);
    }
    this.signalStreak = 0;
    this.streak += 1;
    if (this.recoversByItself.has(source) || this.streak < SILENT_SAMPLES_BEFORE_RESTART) return this.decision(false);
    if (this.attempts >= SILENT_MAX_RESTARTS) {
      this.silent = true;
      return this.decision(false);
    }
    const gap = this.attempts === 0 ? 0 : SILENT_RETRY_GAPS_MS[this.attempts - 1];
    if (this.lastRestart !== undefined && now - this.lastRestart < gap) return this.decision(false);
    this.attempts += 1;
    this.lastRestart = now;
    this.streak = 0;
    return this.decision(true);
  }

  /** Muted, push-to-talk idle, gone, or reconnected by hand: the silence starts over. */
  reset(): void {
    this.streak = 0;
    this.signalStreak = 0;
    this.attempts = 0;
    this.silent = false;
  }

  private decision(reopen: boolean): SilentCaptureDecision {
    return { reopen, isSilent: this.silent };
  }
}

/** Whether a block of samples is exact digital silence. */
export function isDigitalSilence(samples: Float32Array): boolean {
  for (const v of samples) if (v !== 0) return false;
  return true;
}
