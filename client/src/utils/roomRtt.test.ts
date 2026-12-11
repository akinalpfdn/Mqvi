/**
 * The voice panel's RTT, read from livekit-client's public fields: the signal connection's measurement
 * first, then the ICE candidate pair of the subscriber transport, or of the publisher in single peer
 * connection mode.
 */
import { describe, it, expect } from "vitest";
import type { Room } from "livekit-client";
import { readRoomRtt } from "./roomRtt";

function stats(...reports: Record<string, unknown>[]) {
  return { forEach: (fn: (report: Record<string, unknown>) => void) => reports.forEach(fn) };
}

const nominated = (seconds: number) => ({ type: "candidate-pair", nominated: true, currentRoundTripTime: seconds });

/** The fields readRoomRtt touches; real Rooms in the app. */
function room(engine: unknown): Pick<Room, "engine"> {
  return { engine } as Pick<Room, "engine">;
}

describe("the room's RTT", () => {
  it("should take the signal connection's measurement when there is one", async () => {
    const rtt = await readRoomRtt(room({ client: { rtt: 41.6 }, pcManager: undefined }));

    expect(rtt).toBe(42);
  });

  it("should fall back to the subscriber's nominated candidate pair", async () => {
    const rtt = await readRoomRtt(
      room({
        client: { rtt: 0 },
        pcManager: {
          subscriber: { getStats: async () => stats({ type: "candidate-pair", nominated: false, currentRoundTripTime: 0.5 }, nominated(0.038)) },
          publisher: { getStats: async () => stats(nominated(0.9)) },
        },
      })
    );

    expect(rtt).toBe(38);
  });

  it("should use the publisher in single peer connection mode, where there is no subscriber", async () => {
    const rtt = await readRoomRtt(
      room({ client: { rtt: 0 }, pcManager: { subscriber: undefined, publisher: { getStats: async () => stats(nominated(0.025)) } } })
    );

    expect(rtt).toBe(25);
  });

  it("should give nothing before the room has measured anything", async () => {
    expect(await readRoomRtt(room({ client: { rtt: 0 }, pcManager: undefined }))).toBeNull();
    expect(await readRoomRtt(room(undefined))).toBeNull();
  });
});
