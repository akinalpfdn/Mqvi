/**
 * Which processor the microphone needs, and whether its track already has one.
 *
 * Whether a track is processed is read from the track itself, never remembered: LiveKit destroys
 * the processor together with the track when the room disconnects, and the track published after a
 * rejoin starts without one.
 */
import type { NoiseReductionMode } from "../stores/slices/voiceSettingsSlice";

/** "none" means publish the track untouched. */
export type ProcessorKind = "rnnoise" | "gtcrn" | "vadgate" | "none";

export function desiredProcessor(mode: NoiseReductionMode, sensitivity: number, inputVolume: number): ProcessorKind {
  if (mode === "standard") return "rnnoise";
  if (mode === "strong") return "gtcrn";
  // Denoising off, but the sensitivity gate is a separate control and still applies. At 100 the
  // gate is fully open; it is still needed when the input level is not unity, since the level is
  // applied inside a processor.
  if (sensitivity < 100 || inputVolume !== 100) return "vadgate";
  return "none";
}

type ProcessableTrack<P> = {
  getProcessor(): unknown;
  setProcessor(processor: P): Promise<void>;
};

/** Attaches a processor of the desired kind to a track that has none; returns what it attached. */
export async function ensureProcessor<P>(
  track: ProcessableTrack<P>,
  desired: ProcessorKind,
  create: (kind: Exclude<ProcessorKind, "none">) => P
): Promise<P | null> {
  if (desired === "none" || track.getProcessor()) return null;
  const processor = create(desired);
  await track.setProcessor(processor);
  return processor;
}
