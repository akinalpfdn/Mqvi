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

export type AdjustableProcessor = {
  setMicSensitivity(sensitivity: number): void;
  setInputVolume(volume: number): void;
};

type ProcessableTrack<P> = {
  getProcessor(): unknown;
  setProcessor(processor: P): Promise<void>;
  stopProcessor(): Promise<void>;
};

/**
 * Brings the track's processor to the desired kind and levels: one of the right kind is adjusted,
 * anything else replaced. Returns what is attached afterwards.
 *
 * Never run two at once on a track: LiveKit shows a processor through getProcessor() only once its
 * init() is done, so a second run would see none and decide on that.
 */
export async function reconcileProcessor<P extends AdjustableProcessor>(
  track: ProcessableTrack<P>,
  desired: ProcessorKind,
  levels: { sensitivity: number; inputVolume: number },
  create: (kind: Exclude<ProcessorKind, "none">) => P,
  kindOf: (processor: P | null) => ProcessorKind
): Promise<P | null> {
  // Only processors made by `create` are ever attached to the mic track.
  const live = (track.getProcessor() as P | undefined) ?? null;
  if (desired === kindOf(live)) {
    live?.setMicSensitivity(levels.sensitivity);
    live?.setInputVolume(levels.inputVolume);
    return live;
  }
  if (live) await track.stopProcessor();
  if (desired === "none") return null;
  const processor = create(desired);
  await track.setProcessor(processor);
  return processor;
}
