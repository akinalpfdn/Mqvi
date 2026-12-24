/**
 * The user's own join and leave. A join asks for the call — it moves here from another device of the
 * user — and a leave reaches the server over HTTP as well, so a half-open socket cannot swallow it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const h = vi.hoisted(() => ({ announceVoiceLeave: vi.fn(), switchVoiceChannel: vi.fn() }));
vi.mock("../stores/shared/voiceLeaveOutbox", () => ({ announceVoiceLeave: h.announceVoiceLeave }));
vi.mock("../stores/shared/voiceSwitch", () => ({ switchVoiceChannel: h.switchVoiceChannel }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { useVoice } from "./useVoice";
import { useVoiceStore } from "../stores/voiceStore";
import { useToastStore } from "../stores/toastStore";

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
  it("shares a pending join across repeated taps on the same room", async () => {
    const result = voice();
    await act(async () => {
      await Promise.all([result.current.joinVoice("vc"), result.current.joinVoice("vc")]);
    });
    expect(joinVoiceChannel).toHaveBeenCalledTimes(1);
    expect(sendVoiceJoin).toHaveBeenCalledTimes(1);
  });

  it("should join with the join intent", async () => {
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceJoin).toHaveBeenCalledWith("vc", "join");
  });

  it("should leave the old call over the websocket only when switching channels", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(sendVoiceLeave).toHaveBeenCalledWith("old", "switch_fallback");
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

  it("should keep the user in their call and say so when the new channel cannot be joined", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    h.switchVoiceChannel.mockResolvedValue("kept");
    const addToast = vi.spyOn(useToastStore.getState(), "addToast");
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(addToast).toHaveBeenCalledWith("error", "voice:channelSwitchFailed", 6000);
    expect(leaveVoiceChannel).not.toHaveBeenCalled();
    expect(sendVoiceLeave).not.toHaveBeenCalled();
    expect(joinVoiceChannel).not.toHaveBeenCalled();
    addToast.mockRestore();
  });

  it("should say the call ended when the new channel's room could not be joined", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "old" });
    h.switchVoiceChannel.mockResolvedValue("failed");
    const addToast = vi.spyOn(useToastStore.getState(), "addToast");
    const result = voice();

    await act(() => result.current.joinVoice("vc"));

    expect(addToast).toHaveBeenCalledWith("error", "voice:youWereDisconnected", 6000);
    expect(joinVoiceChannel).not.toHaveBeenCalled();
    addToast.mockRestore();
  });

  it("should announce the user's leave, naming the call", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc" });
    const result = voice();

    act(() => result.current.leaveVoice());

    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc", "hang_up");
    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
  });

  // The hang-up button passes leaveVoice straight to onClick, so it is called with the event.
  it("should report a hang-up when it is used as a click handler", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc" });
    const onClick = voice().current.leaveVoice as (event?: unknown) => void;

    act(() => onClick(new MouseEvent("click")));

    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc", "hang_up");
  });

  it("should say why when something other than the hang-up button ends the call", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc" });
    const result = voice();

    act(() => result.current.endVoice("tab_closed"));

    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc", "tab_closed");
  });
});
