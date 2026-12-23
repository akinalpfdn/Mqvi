/** DM histories: what the conversation sync needs to know about DMs, and how it is told apart per account. */
import * as dmApi from "../api/dm";
import { forgetConversation } from "../cache/conversationCache";
import { withSessionLock } from "../crypto/sessionLock";
import { decryptDMMessages } from "../crypto/dmEncryption";
import type { DMChannelWithUser, DMMessage } from "../types";
import { useAuthStore } from "./authStore";
import { useDMPinStore } from "./dmPinStore";
import { useDMStore, type DMStore } from "./dmStore";
import { useE2EEStore } from "./e2eeStore";
import { createConversationSync, type ConversationSync } from "./shared/conversationSync";
import { reportDMDelivered } from "./shared/dmDeliveryReports";
import { isE2EESettled } from "./shared/e2eeStatus";
import { dmPages } from "./shared/messagePages";
import { getOpenConversations, useUIStore } from "./uiStore";

const owner = () => useAuthStore.getState().user?.id;

const openTab = (id: string) => getOpenConversations().find((tab) => tab.type === "dm" && tab.channelId === id);

export const isOpenDM = (id: string) => openTab(id) !== undefined;

const isOnScreen = (id: string) => openTab(id)?.isOnScreen === true;

const inboxPreview = (id: string) =>
  useDMStore.getState().channels.find((channel) => channel.id === id)?.last_message;

export function matchesPreview(message: DMMessage | undefined, preview: NonNullable<DMChannelWithUser["last_message"]>) {
  return message?.id === preview.id && (message.edited_at ?? null) === (preview.edited_at ?? null);
}

/** Reports the newest received message of the other participant: the sender's double tick. */
function reportNewestReceived(channelId: string, rows: DMMessage[]): void {
  const me = owner();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].user_id !== me) return reportDMDelivered(channelId, rows[i].id);
  }
}

function retireConversation(channelId: string) {
  forgetConversation("dm", channelId);
  dmSync.forget(channelId);
  const dm = useDMStore.getState();
  if (dm.selectedDMId === channelId) dm.selectDM(null);
  useUIStore.getState().closeDMTab(channelId);
}

export const dmSync: ConversationSync<DMMessage> = createConversationSync<DMMessage>({
  lists: () => useDMStore.getState(),
  write: (patch) => useDMStore.setState(patch),
  owner,
  isOpen: isOpenDM,
  isOnScreen,
  readPage: (id, before, limit, signal) =>
    signal ? dmApi.getDMMessages(id, before, limit, signal) : dmApi.getDMMessages(id, before, limit),
  readChanges: (id, after, signal) => dmApi.getDMChanges(id, after, signal),
  watch: dmPages,
  // Once decryption starts it finishes its cache transaction before another page reads those keys.
  // The lock is per conversation, separate from the per-device Signal lock.
  open: (id, messages, current, unchanged) => withSessionLock("dm-history:" + id, async () => {
    if (!current()) return undefined;
    return decryptDMMessages(messages, unchanged, owner());
  }),
  mustWait: (messages) =>
    !isE2EESettled(useE2EEStore.getState().initStatus) && messages.some((m) => m.encryption_version === 1),
  retire: retireConversation,
  // Checked on every answer, live changes included: a deletion replaces or clears the preview waited for.
  agrees: (id, rows) => {
    const latest = inboxPreview(id);
    return !latest || rows.some((m) => matchesPreview(m, latest));
  },
  hasUnseen: (id) => !!inboxPreview(id),
  received: reportNewestReceived,
  edited: (id, messages) => useDMPinStore.getState().updatePins(id, messages),
  deleted: (id, messageIds) => useDMPinStore.getState().dropPins(id, messageIds),
  // Only the panel shows the list, and it reads it on opening; the rows carry their own pin mark.
  pinsChanged: (id) => {
    const { pins, fetchPins } = useDMPinStore.getState();
    if (pins[id] && isOnScreen(id)) void fetchPins(id);
  },
  hintSpreadMs: 0,
});

let refreshes = 0;

/**
 * Starts the gap before navigation mounts the conversation: the batched inbox request can then join
 * the mount's read, even if that one already finished.
 */
export function beginDMRefresh(): number {
  dmSync.interrupted();
  return ++refreshes;
}

export const currentDMRefresh = () => refreshes;

/**
 * A legacy list gives us only second-resolution timestamps. Do not match those
 * against a restored page until its contents have been checked.
 */
export function inboxLatest(state: DMStore, channel: DMChannelWithUser) {
  if (!channel.last_message && dmSync.isBehind(channel.id)) return undefined;
  return state.messagesByChannel[channel.id]?.at(-1);
}

/**
 * A socket echo can carry the same envelope as an in-flight page. The
 * conversation lock covers lookup, decryption and persistence in both paths.
 */
export async function receiveEncryptedDM(
  message: DMMessage, receive: (valid: () => boolean) => Promise<void>,
) {
  const account = owner();
  const read = dmPages.beginReceive(message.dm_channel_id);
  // Not the key generation: the socket delivers this once. Dropping it over a key refresh would
  // lose the badge and, with the ratchet key spent, the text itself.
  const valid = () => account === owner() && read.unchanged(message.id);
  try {
    await withSessionLock("dm-history:" + message.dm_channel_id, async () => {
      if (valid()) await receive(valid);
    });
  } finally {
    read.close();
  }
}
