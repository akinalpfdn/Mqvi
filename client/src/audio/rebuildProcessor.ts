import type { AudioProcessorOptions } from "livekit-client";
import { MIC_TRACE_ENABLED, describeCapture, micTrace } from "./micTrace";

interface RebuildableProcessor {
  readonly name: string;
  processedTrack?: MediaStreamTrack;
  init(opts: AudioProcessorOptions): Promise<void>;
  destroy(): Promise<void>;
}

/**
 * A processor's restart: tears its graph down and builds it again on LiveKit's new capture track (a
 * device change, a mic that ended) or new audio context. livekit-client (2.26+) passes the context on
 * every restart; without one there is nothing to build on, so it fails loudly instead of leaving a
 * silent mic.
 */
export async function rebuildProcessor(processor: RebuildableProcessor, opts: AudioProcessorOptions): Promise<void> {
  if (MIC_TRACE_ENABLED) {
    micTrace("processor_restart", { name: processor.name, contextGiven: !!opts.audioContext, capture: describeCapture(opts.track) });
  }
  if (!opts.audioContext) throw new Error(`${processor.name}: restarted without an audio context`);
  await processor.destroy();
  try {
    await processor.init(opts);
  } catch (err) {
    micTrace("processor_restart_error", { name: processor.name, error: String(err) });
    throw err;
  }
  micTrace("processor_restarted", { name: processor.name, processedTrackId: processor.processedTrack?.id ?? null, contextState: opts.audioContext.state });
}
