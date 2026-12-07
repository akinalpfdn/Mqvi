import type { LocalTrack } from "livekit-client";

/**
 * The capture a local mic track is fed by. With a processor attached, LiveKit's mediaStreamTrack is
 * the processor's output: it names no device and never goes silent. Our processors expose the capture
 * as captureTrack; a processor without it gives undefined, as reading its output as the mic would make
 * a dead or wrong mic look healthy.
 */
export function rawCaptureTrack(track: LocalTrack): MediaStreamTrack | undefined {
  const processor = track.getProcessor() as { captureTrack?: MediaStreamTrack } | undefined;
  return processor ? processor.captureTrack : track.mediaStreamTrack;
}
