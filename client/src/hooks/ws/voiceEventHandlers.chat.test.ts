import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useChannelStore } from "../../stores/channelStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { playNotificationSound } from "../../utils/sounds";
import type { User } from "../../types";
import { handleVoiceEvent } from "./voiceEventHandlers";

vi.mock("../../utils/sounds", () => ({ playNotificationSound: vi.fn() }));

const session = "1734528910123456789";
const ctx = { sendVoiceJoin: vi.fn() };
const chat = useVoiceMessageStore.getState;
function incoming(id: string, extra = {}) {
  return handleVoiceEvent({ op: "voice_message_create", d: {
    channel_id: "vc", user_id: "peer", session_id: session, id, ...extra,
  } }, ctx);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "me" } as User });
  useAppFocusStore.setState({ isForeground: true });
  useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "server", channelTimers: { vc: 1734528910123 } });
  useVoiceMessageStore.setState(useVoiceMessageStore.getInitialState());
  useServerStore.setState({ mutedServerIds: new Set() });
  useChannelStore.setState({ mutedChannelIds: new Set() });
  useBlockStore.setState({ blockedUserIds: [], hasLoaded: true });
});
afterEach(() => { vi.useRealTimers(); });

it("counts unique live messages before the first panel open, without fetching or storing content", async () => {
  await incoming("a");
  await incoming("a");
  vi.advanceTimersByTime(2999);
  await incoming("b", { content: null, attachments: [{ id: "image" }] });
  expect(playNotificationSound).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  await incoming("c");
  expect(playNotificationSound).toHaveBeenCalledTimes(2);
  expect(chat().unread?.ids.size).toBe(3);
  expect(chat().sessions.vc).toBeUndefined();
  expect(chat().messagesByChannel.vc).toBeUndefined();
  await handleVoiceEvent({ op: "voice_message_delete", d: { channel_id: "vc", id: "b" } }, ctx);
  expect(chat().unread?.ids).toEqual(new Set(["a", "c"]));
});

it("ignores self, blocked senders, muted rooms, other rooms and stale sessions", async () => {
  await incoming("self", { user_id: "me" });
  await incoming("outside", { channel_id: "other" });
  await incoming("old", { session_id: "1734528910122456789" });
  useBlockStore.setState({ blockedUserIds: ["blocked"] });
  await incoming("blocked", { user_id: "blocked" });
  useChannelStore.setState({ mutedChannelIds: new Set(["vc"]) });
  await incoming("muted");
  useChannelStore.setState({ mutedChannelIds: new Set() });
  useServerStore.setState({ mutedServerIds: new Set(["server"]) });
  await incoming("server-muted");
  expect(chat().unread).toBeNull();
  expect(playNotificationSound).not.toHaveBeenCalled();
});

it("drops counts and the cooldown on move or room end", async () => {
  await incoming("a");
  useVoiceStore.setState({ currentVoiceChannelId: "new" });
  expect(chat().unread).toBeNull();
  await incoming("b", { channel_id: "new" });
  expect(playNotificationSound).toHaveBeenCalledTimes(2);
  await handleVoiceEvent({ op: "voice_channel_timer_stop", d: { channel_id: "new" } }, ctx);
  expect(chat().unread).toBeNull();
});

it("does not count an initial history row or a duplicate after the panel closes", async () => {
  useVoiceMessageStore.setState({ sessions: { vc: {
    identity: new AbortController(), sessionId: session, ready: true, before: "", interactive: true, canManage: false,
  } } });
  const stop = chat().observeChat("vc");
  await incoming("visible");
  stop();
  await incoming("visible");
  await incoming("mismatch", { session_id: "old" });
  expect(playNotificationSound).not.toHaveBeenCalled();
  await incoming("next");
  expect(chat().unread?.ids.size).toBe(1);
  expect(playNotificationSound).toHaveBeenCalledOnce();
});

it("should stop showing someone as typing once their voice chat message arrives", async () => {
  useMessageStore.getState().handleTypingStart("vc", { id: "peer", name: "Peer" });
  useMessageStore.getState().handleTypingStart("vc", { id: "other", name: "Other" });
  await incoming("typed");
  expect(useMessageStore.getState().typingUsers.vc).toEqual([{ id: "other", name: "Other" }]);
});
