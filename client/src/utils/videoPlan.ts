/** How large and how fine a video is written, so that it fits a message. */

import type { Size } from "./photoEdit";

export type VideoPlan = { width: number; height: number; videoBits: number; audioBits: number; /** What it will weigh, about. */ bytes: number };

/** By the shorter side: what looks good, and the least that still does. Bits a second. */
const STEPS = [
  { side: 1080, good: 8_000_000, least: 3_500_000 },
  { side: 720, good: 5_000_000, least: 1_600_000 },
  { side: 480, good: 2_500_000, least: 800_000 },
  { side: 360, good: 1_200_000, least: 400_000 },
  { side: 240, good: 600_000, least: 180_000 },
];
const AUDIO_BITS = 128_000;
const LOW_AUDIO_BITS = 64_000;
/** An encoder does not hit its mark exactly, and the file has an index too. */
const SPARE = 0.92;

/** Encoders take even sides only. */
const even = (side: number) => Math.max(2, Math.round(side / 2) * 2);

/** Null when it is too long to fit at any quality. `tighter` below 1 after one that came out too large. */
export function planVideo(crop: Size, durationMs: number, hasSound: boolean, maxBytes: number, tighter = 1): VideoPlan | null {
  const seconds = Math.max(0.5, durationMs / 1000);
  const room = (maxBytes * 8 * SPARE * tighter) / seconds;
  const short = Math.min(crop.width, crop.height);
  for (const step of STEPS) {
    const audioBits = !hasSound ? 0 : step.side >= 480 ? AUDIO_BITS : LOW_AUDIO_BITS;
    const isLast = step === STEPS[STEPS.length - 1];
    // A picture that is small already takes the step it belongs to.
    if (!isLast && short < step.side * 0.75) continue;
    if (room - audioBits < step.least) continue;
    const scale = Math.min(1, step.side / short);
    const videoBits = Math.round(Math.min(step.good, room - audioBits));
    return { width: even(crop.width * scale), height: even(crop.height * scale), videoBits, audioBits, bytes: Math.round(((videoBits + audioBits) * seconds) / 8) };
  }
  return null;
}
