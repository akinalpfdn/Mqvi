import type { AudioProcessorOptions } from "livekit-client";
import { MIC_TRACE_ENABLED, describeCapture, micTrace } from "./micTrace";

interface RestartableProcessor {
  readonly name: string;
  processedTrack?: MediaStreamTrack;
  init(opts: AudioProcessorOptions): Promise<void>;
  destroy(): Promise<void>;
}

/**
 * A processor's restart: tears its graph down and builds it again on LiveKit's new capture track (a
 * device change, a mic that ended). LiveKit calls restart with the track only, no audioContext,
 * whatever its types say: built on undefined, the graph threw after the old one was gone and the mic
 * went silent for good. The context the processor was initialised with is used instead.
 */
export async function restartOnOwnContext(
  processor: RestartableProcessor,
  opts: AudioProcessorOptions,
  ownContext: AudioContext | null
): Promise<void> {
  const audioContext = opts.audioContext ?? ownContext;
  if (MIC_TRACE_ENABLED) {
    micTrace("processor_restart", { name: processor.name, contextGiven: !!opts.audioContext, capture: describeCapture(opts.track) });
  }
  if (!audioContext) throw new Error(`${processor.name}: restarted before it was initialised`);
  await processor.destroy();
  try {
    await processor.init({ ...opts, audioContext });
  } catch (err) {
    micTrace("processor_restart_error", { name: processor.name, error: String(err) });
    throw err;
  }
  micTrace("processor_restarted", { name: processor.name, processedTrackId: processor.processedTrack?.id ?? null, contextState: audioContext.state });
}
