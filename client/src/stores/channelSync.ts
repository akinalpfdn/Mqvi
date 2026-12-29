/** Channel histories: what the conversation sync needs to know about channels. */
import * as messageApi from "../api/messages";
import { forgetConversation } from "../cache/conversationCache";
import { decryptChannelMessages } from "../crypto/channelEncryption";
import type { APIResponse, Message } from "../types";
import { isAppInForeground } from "./appFocusStore";
import { useAuthStore } from "./authStore";
import { useE2EEStore } from "./e2eeStore";
import { useMessageStore } from "./messageStore";
import { usePinStore } from "./pinStore";
import { useReadStateStore } from "./readStateStore";
import { useServerStore } from "./serverStore";
import { isChatEntering } from "./shared/chatEntrance";
import { createConversationSync, type ConversationSync } from "./shared/conversationSync";
import { isE2EESettled } from "./shared/e2eeStatus";
import { channelPages } from "./shared/messagePages";
import { getOpenConversations, isConversationOnScreen, useUIStore } from "./uiStore";

/** Bulk changes reach every member at once. */
export const HINT_SPREAD_MS = 3000;

// A channel can be open in more than one place.
const openTabs = (id: string) => getOpenConversations().filter((tab) => tab.type === "text" && tab.channelId === id);

const isOnScreen = (id: string) => isConversationOnScreen("text", id);

/** A tab can hold a channel of a server that is not the active one. */
const serverOf = (id: string) =>
  useReadStateStore.getState().channelServerMap[id] ??
  openTabs(id).find((tab) => tab.serverId)?.serverId ??
  useServerStore.getState().activeServerId ?? undefined;

async function inItsServer<T>(id: string, read: (serverId: string) => Promise<APIResponse<T>>): Promise<APIResponse<T>> {
  const serverId = serverOf(id);
  return serverId ? read(serverId) : { success: false };
}

// An answer may arrive during entry, after a tab switch or after focus loss.
// ChatArea will acknowledge the held rows when it becomes visible again. A phone's reads belong to PhoneNavigation.
const isBeingRead = (id: string) =>
  !useUIStore.getState().singleConversation && !isChatEntering(id) && isAppInForeground() && isOnScreen(id);

function received(id: string, rows: Message[]) {
  const last = rows.at(-1);
  if (last && isBeingRead(id)) useReadStateStore.getState().markAsRead(id, last.id);
  void usePinStore.getState().fetchOwedPins(id);
}

function retireConversation(id: string) {
  forgetConversation("channel", id);
  channelSync.forget(id);
  useUIStore.getState().closeTextTabByChannel(id);
}

export const channelSync: ConversationSync<Message> = createConversationSync<Message>({
  lists: () => useMessageStore.getState(),
  write: (patch) => useMessageStore.setState(patch),
  owner: () => useAuthStore.getState().user?.id,
  isOpen: (id) => openTabs(id).length > 0,
  isOnScreen,
  readPage: (id, before, limit, signal) => inItsServer(id, (serverId) =>
    signal ? messageApi.getMessages(serverId, id, before, limit, signal) : messageApi.getMessages(serverId, id, before, limit)),
  readChanges: (id, after, signal) => inItsServer(id, (serverId) => messageApi.getChanges(serverId, id, after, signal)),
  watch: channelPages,
  open: (_id, messages, _current, unchanged) => decryptChannelMessages(messages, unchanged),
  mustWait: (messages) =>
    !isE2EESettled(useE2EEStore.getState().initStatus) && messages.some((m) => m.encryption_version === 1),
  retire: retireConversation,
  // Nothing else on this device says what a channel's newest message is.
  agrees: () => true,
  hasUnseen: () => false,
  caughtUp: () => {},
  received,
  edited: (id, messages) => usePinStore.getState().updatePins(id, messages),
  // A deleted message takes its pin with it, and the server announces only the delete.
  deleted: (id, messageIds) => usePinStore.getState().dropPins(id, messageIds),
  // A channel that comes on screen reads its pins by itself.
  pinsChanged: (id) => {
    if (isOnScreen(id)) void usePinStore.getState().fetchPins(id, serverOf(id));
  },
  hintSpreadMs: HINT_SPREAD_MS,
});

const heldChannels = () => Object.keys(useMessageStore.getState().messagesByChannel);

/** Nothing is sent to a user who may not read a channel, so what is held may have fallen behind. */
export function accessMayHaveChanged(channelId: string) {
  if (useMessageStore.getState().messagesByChannel[channelId]) channelSync.markBehind(channelId);
}

export function serverAccessMayHaveChanged(serverId: string) {
  for (const id of heldChannels()) if (serverOf(id) === serverId) channelSync.markBehind(id);
}

/** Messages of the channel were deleted in bulk. Its rows follow the change log, its badge only the server's count. */
export function changedInBulk(id: string, seq: number) {
  channelSync.hinted(id, seq);
  useReadStateStore.getState().recountUnread(id, Math.random() * HINT_SPREAD_MS);
}

/** Channels this user can see again; the ones on screen cannot wait for the next visit. */
export function accessReturned(channelIds: string[]) {
  for (const id of channelIds) {
    accessMayHaveChanged(id);
    if (isOnScreen(id)) void channelSync.makeCurrent(id);
  }
}
