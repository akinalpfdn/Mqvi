/**
 * In the mobile apps a move the server hands to the native engine is awaited, and the page moves the call
 * itself only on the server's voice_move_fallback for that move. The handler must pass the move's number
 * and the hand-over flag through, and act on the fallback.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({ playJoinSound: vi.fn(), playLeaveSound: vi.fn(), closeAudioContext: vi.fn() }));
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
vi.mock("../../utils/devicePermissions", () => ({ ensureMicPermission: vi.fn(async () => true) }));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  usesNativeVoice: () => true,
  nativeVoiceConnect: vi.fn(async () => true),
  nativeVoiceDisconnect: vi.fn(async () => {}),
  stopNativeVoiceSession: vi.fn(),
  startVoiceCallService: vi.fn(async () => {}),
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../../stores/voiceStore";
import { useServerStore } from "../../stores/serverStore";
import type { WSMessage, ServerListItem } from "../../types";
import type { WSHandlerContext } from "./types";

const ctx = { sendVoiceJoin: vi.fn() } as unknown as WSHandlerContext;

function event(op: string, d: Record<string, unknown>): WSMessage {
  return { op, d, seq: 1 } as unknown as WSMessage;
}

beforeEach(() => {
  vi.mocked(getVoiceToken).mockClear();
  // Fixture: id and name are what the handler reads.
  const servers = [{ id: "srv-voice", name: "Voice home", icon_url: null }] as unknown as ServerListItem[];
  useServerStore.setState({ servers, activeServerId: "srv-voice", activeServer: null });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc-old",
    currentVoiceServerId: "srv-voice",
    voiceJoinId: "join-1",
    _pendingMove: null,
  });
});

describe("a handed-over move in the mobile apps", () => {
  it("should await the engine, naming the move and the call it was made in", async () => {
    await handleVoiceEvent(event("voice_force_move", { channel_id: "vc-new", server_id: "srv-voice", seq: 42, handover: true }), ctx);

    expect(useVoiceStore.getState()._pendingMove).toMatchObject({ seq: 42, channelId: "vc-new", joinId: "join-1" });
    expect(getVoiceToken).not.toHaveBeenCalled();
  });

  it("should move the call itself on the server's fallback for that move", async () => {
    await handleVoiceEvent(event("voice_force_move", { channel_id: "vc-new", server_id: "srv-voice", seq: 42, handover: true }), ctx);

    await handleVoiceEvent(event("voice_move_fallback", { seq: 42, channel_id: "vc-new", server_id: "srv-voice" }), ctx);

    await vi.waitFor(() => expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new"));
  });

  it("should ignore a fallback for another move", async () => {
    await handleVoiceEvent(event("voice_force_move", { channel_id: "vc-new", server_id: "srv-voice", seq: 42, handover: true }), ctx);

    await handleVoiceEvent(event("voice_move_fallback", { seq: 41, channel_id: "vc-other", server_id: "srv-voice" }), ctx);

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState()._pendingMove?.seq).toBe(42);
  });
});
