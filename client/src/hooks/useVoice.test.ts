/**
 * The user's own join and leave. A join asks for the call — it moves here from another device of the
 * user — and a leave reaches the server over HTTP as well, so a half-open socket cannot swallow it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const h = vi.hoisted(() => ({ announceVoiceLeave: vi.fn(), switchVoiceChannel: vi.fn() }));
vi.mock("../stores/shared/voiceLeaveOutbox", () => ({ announceVoiceLeave: h.announceVoiceLeave }));
vi.mock("../stores/shared/voiceSwitch", () => ({ switchVoiceChannel: h.switchVoiceChannel }));

import { useVoice } from "./useVoice";
import { useVoiceStore } from "../stores/voiceStore";

const sendVoiceJoin = vi.fn();
const sendVoiceLeave = vi.fn();
const leaveVoiceChannel = vi.fn();
const joinVoiceChannel = vi.fn();

beforeEach(() => {
  h.announceVoiceLeave.mockReset();
  h.switchVoiceChannel.mockReset().mockResolvedValue("unavailable");
  sendVoiceJoin.mockReset();
  sendVoiceLeave.mockReset();
  leaveVoiceChannel.mockReset();
  joinVoiceChannel.mockReset().mockResolvedValue({ token: "t", url: "wss://lk", channel_id: "vc" });
  useVoiceStore.setState({ currentVoiceChannelId: null, leaveVoiceChannel, joinVoiceChannel });
});

function voice() {
  return renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave, sendVoiceStateUpdate: vi.fn() })).result;
}

describe("useVoice", () => {
  it("should join with the join intent", async () => {
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceJoin).toHaveBeenCalledWith("vc", "join");
  });

  it("should leave the old call over the websocket only when switching channels", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceLeave).toHaveBeenCalledWith("old");
    expect(h.announceVoiceLeave).not.toHaveBeenCalled();
  });

  it("should ask for the call in the new channel once its room is swapped, without leaving or joining again", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    h.switchVoiceChannel.mockResolvedValue("switched");
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceJoin).toHaveBeenCalledWith("vc", "join");
    expect(leaveVoiceChannel).not.toHaveBeenCalled();
    expect(joinVoiceChannel).not.toHaveBeenCalled();
  });

  it("should do nothing more when a leave or a move overtook the switch", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    h.switchVoiceChannel.mockResolvedValue("abandoned");
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceJoin).not.toHaveBeenCalled();
    expect(leaveVoiceChannel).not.toHaveBeenCalled();
    expect(joinVoiceChannel).not.toHaveBeenCalled();
  });

  it("should announce the user's leave, naming the call", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc" });
    const result = voice();

    act(() => result.current.leaveVoice());

    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc");
    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
  });
});
