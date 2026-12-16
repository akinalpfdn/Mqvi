import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "../../i18n";
import * as api from "../../api/soundboard";
import { useVoiceStore } from "../../stores/voiceStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useSoundboardStore } from "../../stores/soundboardStore";
import { INSTANCE_ID } from "../../utils/deviceId";
import type { P2PCall, SoundboardSound } from "../../types";
import SoundboardPanel from "./SoundboardPanel";

vi.mock("../../api/soundboard", () => ({
  getAllSounds: vi.fn(),
  playCallSound: vi.fn(),
  playSound: vi.fn(),
}));

const call = { id: "call", status: "active" } as P2PCall;
const permitted: SoundboardSound = {
  id: "horn", server_id: "source", name: "Horn", emoji: null, file_url: "/horn.wav",
  file_size: 42, duration_ms: 500, uploaded_by: "u", created_at: "", can_use_in_call: true,
};
const restricted = { ...permitted, server_id: "other", id: "drum", name: "Drum", can_use_in_call: undefined };
const clip = {
  sound_id: "unlisted", sound_name: "Bell", sound_url: "/bell.wav?sig=fresh",
  server_id: "not-a-member", user_id: "peer", username: "Peer",
};
const board = useSoundboardStore.getState;

function stubAudio() {
  const pause = vi.fn();
  const play = vi.fn().mockResolvedValue(undefined);
  class AudioStub {
    src: string;
    constructor(src: string) { this.src = src; }
    volume = 1;
    play = play;
    pause = pause;
    addEventListener = vi.fn();
  }
  vi.stubGlobal("Audio", AudioStub);
  return { play, pause };
}

beforeEach(() => {
  vi.clearAllMocks();
  useP2PCallStore.setState({ activeCall: call, isDeafened: false });
  useVoiceStore.setState({ currentVoiceChannelId: null, voiceTarget: { kind: "call", callId: "call" }, isDeafened: false, isServerDeafened: false });
  useSoundboardStore.setState({ muted: false, volume: 0.3 });
  vi.mocked(api.getAllSounds).mockResolvedValue({ success: true, data: [permitted, restricted] });
  vi.mocked(api.playCallSound).mockResolvedValue({ success: true });
  vi.mocked(api.playSound).mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  board().clearForServerSwitch();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("soundboard playback", () => {
  it.each(["channel", "server deafen", "LiveKit DM", "native DM"])(
    "stops the current clip and ignores new clips until undeafened in %s", (mode) => {
      vi.useFakeTimers();
      const { play, pause } = stubAudio();
      const channel = mode === "channel" || mode === "server deafen";
      if (channel) {
        useP2PCallStore.setState({ activeCall: null });
        useVoiceStore.setState({ currentVoiceChannelId: "vc", voiceTarget: { kind: "channel", channelId: "vc", serverId: "s" } });
      } else if (mode === "native DM") {
        useVoiceStore.setState({ voiceTarget: null });
      }
      const toggle = (off: boolean) => {
        if (mode === "native DM") useP2PCallStore.setState({ isDeafened: off });
        else if (mode === "server deafen") useVoiceStore.setState({ isServerDeafened: off });
        else useVoiceStore.setState({ isDeafened: off });
      };
      const receive = () => board().handleSoundPlay(channel ? { ...clip, channel_id: "vc" } : { ...clip, call_id: call.id });
      receive();
      expect(play).toHaveBeenCalledOnce();
      toggle(true);
      expect(pause).toHaveBeenCalledOnce();
      expect(board().playingSound).toBeNull();
      receive();
      toggle(false);
      expect(play).toHaveBeenCalledOnce();
      receive();
      expect(play).toHaveBeenCalledTimes(2);
    }
  );

  it("counts and plays only permitted sources, binding the click to the answering app", async () => {
    render(<SoundboardPanel />);
    const horn = await screen.findByTitle("Horn");
    expect(screen.getByText("1", { selector: ".sb-count" })).toBeInTheDocument();
    expect(screen.queryByText("Drum")).not.toBeInTheDocument();
    fireEvent.click(horn);
    expect(api.playCallSound).toHaveBeenCalledWith("source", "horn", "call", INSTANCE_ID);
    expect(api.playSound).not.toHaveBeenCalled();
  });

  it("keeps cross-server channel sounds and never redirects a stale call click there", async () => {
    useP2PCallStore.setState({ activeCall: null });
    useVoiceStore.setState({ voiceTarget: { kind: "channel", channelId: "vc", serverId: "source" }, currentVoiceChannelId: "vc" });
    render(<SoundboardPanel />);
    fireEvent.click(await screen.findByTitle("Drum"));
    await board().playSound("horn", call.id);
    expect(api.playSound).toHaveBeenCalledExactlyOnceWith("other", "drum");
    expect(api.playCallSound).not.toHaveBeenCalled();
  });

  it("refreshes permissions after a refusal and reports a cooldown separately", async () => {
    await board().fetchSounds();
    vi.mocked(api.playCallSound).mockResolvedValueOnce({ success: false, httpStatus: 403 });
    await expect(board().playSound("horn", call.id)).resolves.toBe("playFailed");
    expect(api.getAllSounds).toHaveBeenCalledTimes(2);
    vi.mocked(api.playCallSound).mockResolvedValueOnce({ success: false, httpStatus: 429 });
    await expect(board().playSound("horn", call.id)).resolves.toBe("rateLimited");
  });

  it("plays the signed clip without source membership, then stops on hangup and ignores delayed events", () => {
    vi.useFakeTimers();
    const { play, pause } = stubAudio();
    board().handleSoundPlay({ ...clip, channel_id: "vc" });
    board().handleSoundPlay({ ...clip, call_id: "old" });
    expect(play).not.toHaveBeenCalled();
    board().handleSoundPlay({ ...clip, call_id: call.id });
    expect(play.mock.contexts[0]).toMatchObject({ volume: 0.3, src: expect.stringContaining(clip.sound_url) });
    expect(board().playingSound?.userId).toBe("peer");
    useP2PCallStore.setState({ activeCall: null });
    expect(pause).toHaveBeenCalledOnce();
    expect(board().playingSound).toBeNull();
    board().handleSoundPlay({ ...clip, call_id: call.id });
    expect(play).toHaveBeenCalledOnce();
  });

  it("respects shared mute and native or room deafen state", () => {
    vi.useFakeTimers();
    const audio = vi.fn();
    vi.stubGlobal("Audio", audio);
    useSoundboardStore.setState({ muted: true });
    board().handleSoundPlay({ ...clip, call_id: call.id });
    useSoundboardStore.setState({ muted: false });
    useVoiceStore.setState({ isDeafened: true });
    board().handleSoundPlay({ ...clip, call_id: call.id });
    useVoiceStore.setState({ voiceTarget: null, isDeafened: false });
    useP2PCallStore.setState({ isDeafened: true });
    board().handleSoundPlay({ ...clip, call_id: call.id });
    expect(audio).not.toHaveBeenCalled();
  });
});
