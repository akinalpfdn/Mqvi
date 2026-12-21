/**
 * After a drop, against a server that says whose a call is: another device's call is let go, a moved
 * call is followed, a reaped one rejoined, one ended on purpose dropped. A duplicate identity — which
 * is also another device of the user connecting — is asked about instead of rejoined blindly: that
 * blind rejoin took the call straight back and started the device ping-pong.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../api/voice", () => ({ getVoiceStates: vi.fn(), getVoiceSelf: vi.fn() }));
vi.mock("../../utils/deviceId", () => ({ INSTANCE_ID: "app-1" }));

import { getVoiceStates, getVoiceSelf } from "../../api/voice";
import { decideAfterVoiceDropOwned } from "./voiceDropDecision";
import type { VoiceSelf } from "../../types";

const self = vi.mocked(getVoiceSelf);
const states = vi.mocked(getVoiceStates);

const removal = {
  ownership: true,
  serverId: "srv1",
  userId: "me",
  channelId: "vc",
  joinId: "j1",
  joinAcked: true,
  removedBySFU: true,
};

function serverSays(answer: VoiceSelf) {
  self.mockResolvedValue({ success: true, data: answer });
}

beforeEach(() => {
  self.mockReset();
  states.mockReset();
});

describe("decideAfterVoiceDropOwned", () => {
  const plainDrop = { ...removal, removedBySFU: false };

  // A duplicate identity — another app of the user connecting — and a phone waking after another
  // device took its call are plain drops too.
  it("should ask after a plain drop as well", async () => {
    serverSays({ owner: "other", channel_id: "vc" });
    expect(await decideAfterVoiceDropOwned(plainDrop)).toEqual({ action: "replaced" });
  });

  it("should rejoin a plain drop the server cannot account for", async () => {
    serverSays({ owner: "none" });
    expect(await decideAfterVoiceDropOwned(plainDrop)).toEqual({ action: "rejoin", unaccounted: true });
  });

  it("should rejoin a plain drop when the server gives no answer", async () => {
    self.mockResolvedValue({ success: false, error: "offline" });
    expect(await decideAfterVoiceDropOwned(plainDrop)).toEqual({ action: "rejoin" });
  });

  it("should drop a plain drop whose call was ended on purpose", async () => {
    serverSays({ owner: "none", ended: "removed" });
    expect(await decideAfterVoiceDropOwned(plainDrop)).toEqual({ action: "drop" });
  });

  // The call's join id lets the server answer a call another device took over, even after that device left.
  it("should ask this app's question, naming the app and its call", async () => {
    serverSays({ owner: "this", channel_id: "vc" });
    await decideAfterVoiceDropOwned(removal);
    expect(self).toHaveBeenCalledWith("app-1", "j1");
  });

  it("should let the call go when another app of the user holds it", async () => {
    serverSays({ owner: "other", channel_id: "vc" });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({ action: "replaced" });
  });

  it("should rejoin when the call is still this app's here", async () => {
    serverSays({ owner: "this", channel_id: "vc", server_id: "srv1" });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({ action: "rejoin", confirmed: true });
  });

  it("should follow the call when the server moved it", async () => {
    serverSays({ owner: "this", channel_id: "target", server_id: "srv2" });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({
      action: "move",
      target: { channelId: "target", serverId: "srv2" },
    });
  });

  // Main rejoined here; answering "drop" from the voice list cut users off after the orphan sweep.
  it("should rejoin a call the server reaped as abandoned", async () => {
    serverSays({ owner: "none", ended: "reaped" });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({ action: "rejoin", confirmed: true });
  });

  it.each(["removed", "left", undefined] as const)("should drop a call that ended as %s", async (ended) => {
    serverSays({ owner: "none", ended });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({ action: "drop" });
  });

  it("should decide as before when the server gives no answer", async () => {
    self.mockResolvedValue({ success: false, error: "offline" });
    states.mockResolvedValue({ success: true, data: [] });
    expect(await decideAfterVoiceDropOwned(removal)).toEqual({ action: "drop" });
    expect(states).toHaveBeenCalled();
  });

  // The PC's click went into a dead socket: the server knows nothing of the call yet, so its answer
  // ("another device holds it") would close the call the user just made. The rejoin re-sends the join.
  it("should rejoin without asking while the server has not acknowledged the call's join", async () => {
    serverSays({ owner: "other", channel_id: "vc" });

    expect(await decideAfterVoiceDropOwned({ ...removal, joinAcked: false })).toEqual({ action: "rejoin" });
    expect(self).not.toHaveBeenCalled();
  });

  it("should decide as before against a server that does not bind calls to apps", async () => {
    expect(
      await decideAfterVoiceDropOwned({ ...removal, ownership: false, removedBySFU: false })
    ).toEqual({ action: "rejoin" });
    expect(self).not.toHaveBeenCalled();
  });
});
