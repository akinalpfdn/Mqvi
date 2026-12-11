import type { Room } from "livekit-client";

/** The slice of a Room the RTT is read from: public fields of livekit-client 2.26. */
type RttSource = Pick<Room, "engine">;

/**
 * Round-trip time to the SFU in ms, or null while there is none yet. The signal connection's own
 * measurement comes first; otherwise the nominated ICE candidate pair of the subscriber transport,
 * or of the publisher one in single peer connection mode, where there is no subscriber.
 */
export async function readRoomRtt(room: RttSource): Promise<number | null> {
  const engine = room.engine;
  const signalRtt = engine?.client?.rtt;
  if (typeof signalRtt === "number" && signalRtt > 0) return Math.round(signalRtt);

  const transport = engine?.pcManager?.subscriber ?? engine?.pcManager?.publisher;
  const stats = await transport?.getStats();
  let rtt: number | null = null;
  stats?.forEach((report: Record<string, unknown>) => {
    if (
      report.type === "candidate-pair" &&
      report.nominated === true &&
      typeof report.currentRoundTripTime === "number" &&
      report.currentRoundTripTime > 0
    ) {
      rtt = Math.round(report.currentRoundTripTime * 1000);
    }
  });
  return rtt;
}
