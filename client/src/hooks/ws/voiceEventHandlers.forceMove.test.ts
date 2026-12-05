/**
 * A force move joins the channel on the server the event names, never the server on screen: a user
 * browsing another server was recorded in it, its tab pointed there, and a later drop asked that
 * server whether to rejoin, found nothing and dropped them.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));
vi.mock("../../api/voice", () => ({
  getVoiceToken: vi.fn(async (_serverId: string, channelId: string) => ({
    success: true,
    data: { token: "tok", url: "wss://lk", channel_id: channelId },
  })),
}));
vi.mock("../../api/client", async () => ({
  ...(await vi.importActual<typeof import("../../api/client")>("../../api/client")),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  ensureMicPermission: vi.fn(async () => true),
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../../stores/voiceStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore } from "../../stores/uiStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";
import type { ServerListItem } from "../../types";

function forceMove(d: Record<string, unknown>): WSMessage {
  return { op: "voice_force_move", d, seq: 1 } as unknown as WSMessage;
}

async function deliver(msg: WSMessage) {
  await handleVoiceEvent(msg, { sendVoiceJoin: vi.fn() } as unknown as WSHandlerContext);
  await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).not.toBeNull());
}

function voiceTabServer(channelId: string): string | undefined {
  for (const panel of Object.values(useUIStore.getState().panels)) {
    const tab = panel.tabs.find((t) => t.channelId === channelId);
    if (tab) return tab.serverInfo?.serverId;
  }
  return undefined;
}

beforeEach(() => {
  vi.mocked(getVoiceToken).mockClear();
  // Fixture: id and name are what the handler reads.
  const servers = [
    { id: "srv-voice", name: "Voice home", icon_url: null },
    { id: "srv-browsed", name: "Browsed", icon_url: null },
  ] as unknown as ServerListItem[];
  useServerStore.setState({ servers, activeServerId: "srv-browsed", activeServer: null });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc-old",
    currentVoiceServerId: "srv-voice",
    livekitToken: "old",
    isServerMuted: false,
    isServerDeafened: false,
  });
});

describe("voice_force_move", () => {
  it("should join on the server the event names while another server is on screen", async () => {
    await deliver(forceMove({ channel_id: "vc-new", server_id: "srv-voice" }));

    expect(vi.mocked(getVoiceToken).mock.calls[0][0]).toBe("srv-voice");
    expect(useVoiceStore.getState().currentVoiceServerId).toBe("srv-voice");
    expect(voiceTabServer("vc-new")).toBe("srv-voice");
  });

  // The server carries its mute and deafen into the target channel; the client dropping them left a
  // server-deafened user hearing the new channel (deafen is enforced only by the client).
  it("should keep a server mute and deafen through the move", async () => {
    useVoiceStore.setState({ isServerMuted: true, isServerDeafened: true });

    await deliver(forceMove({ channel_id: "vc-new", server_id: "srv-voice" }));

    await vi.waitFor(() => expect(useVoiceStore.getState().isServerDeafened).toBe(true));
    expect(useVoiceStore.getState().isServerMuted).toBe(true);
  });

  it("should stay on the voice channel's server when an older server names none", async () => {
    await deliver(forceMove({ channel_id: "vc-new" }));

    expect(useVoiceStore.getState().currentVoiceServerId).toBe("srv-voice");
  });
});

// VOWN: an older server sends the move to every app of the user; an idle one joined the target and
// took the call from the app that was moved.
describe("voice_force_move reaching an app that is not in a call", () => {
  it("should not join", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null, livekitToken: null });
    const sendVoiceJoin = vi.fn();

    await handleVoiceEvent(forceMove({ channel_id: "vc-new", server_id: "srv-voice" }), { sendVoiceJoin } as unknown as WSHandlerContext);
    await Promise.resolve();

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(sendVoiceJoin).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });
});

describe("voice_force_move's join", () => {
  it("should ask for the call in the target", async () => {
    const sendVoiceJoin = vi.fn();

    await handleVoiceEvent(forceMove({ channel_id: "vc-new", server_id: "srv-voice" }), { sendVoiceJoin } as unknown as WSHandlerContext);

    await vi.waitFor(() => expect(sendVoiceJoin).toHaveBeenCalledWith("vc-new", "join"));
  });
});
