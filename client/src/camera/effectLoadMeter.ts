/** Shader compilation makes the first frames slow on every device. */
const WARM_UP_MS = 3_000;
const WINDOW_MS = 10_000;
/** The effect runs on the interface's own thread, so this share of it is what the user feels as lag. */
const BUSY_SHARE = 0.6;
/** A starved graphics card drops frames without keeping the thread busy. */
const KEPT_SHARE = 0.6;

/** Tells once per camera when the device cannot keep up with the effect. */
export class EffectLoadMeter {
  private start: number;
  private busy = 0;
  private frames = 0;
  private deliveredAtStart: number | undefined;
  private told = false;
  private readonly onSlow: (averageMs: number) => void;

  constructor(now: number, onSlow: (averageMs: number) => void) {
    this.start = now + WARM_UP_MS;
    this.onSlow = onSlow;
  }

  /** `delivered`: frames the camera has produced so far, where the browser counts them. */
  frame(durationMs: number, now: number, delivered?: number) {
    if (this.told || now < this.start) return;
    this.deliveredAtStart ??= delivered;
    this.busy += durationMs;
    this.frames++;
    const elapsed = now - this.start;
    if (elapsed < WINDOW_MS) return;
    const produced = delivered === undefined || this.deliveredAtStart === undefined
      ? 0 : delivered - this.deliveredAtStart;
    // A window far longer than its length is a sleep or a paused camera, not a slow device.
    const measured = elapsed < WINDOW_MS * 2;
    if (measured && (this.busy / elapsed >= BUSY_SHARE || this.frames < produced * KEPT_SHARE)) {
      this.told = true;
      this.onSlow(Math.round(this.busy / this.frames));
    }
    this.start = now;
    this.busy = 0;
    this.frames = 0;
    this.deliveredAtStart = delivered;
  }
}
