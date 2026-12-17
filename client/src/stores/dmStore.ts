import { dmPages, olderPageFailure, type OlderPageResult } from "./shared/messagePages";
import { create } from "zustand";
import i18n from "../i18n";
import * as dmApi from "../api/dm";
import type { DMSearchResult } from "../api/dm";
import { isTransientStatus, type UploadOptions } from "../api/client";
import { buildAttachmentPreview } from "../utils/attachmentPreview";
import { mapWithConcurrency } from "../utils/concurrency";
import { PREVIEW_CONCURRENCY } from "../utils/constants";
import type { DMChannelWithUser, DMMessage, MessageReference } from "../types";
import { withoutPreviewBody } from "./shared/dmPreview";
import { sortChannelsByActivity } from "./shared/dmSort";
import { getOpenConversations, useUIStore } from "./uiStore";
import { useToastStore } from "./toastStore";
import { useE2EEStore, canEncrypt } from "./e2eeStore";
import { useAuthStore } from "./authStore";
import {
  encryptDMMessage,
  decryptDMMessages,
  persistSentPlaintext,
  cacheEditPlaintext,
} from "../crypto/dmEncryption";
import { encodePayload } from "../crypto/e2eePayload";
import { forgetConversation } from "../cache/conversationCache";
import { resyncLimit, withFlag } from "../utils/messageSync";
import { randomId } from "../utils/randomId";
import { reportDMDelivered, reportDMsDeliveredLatest } from "./shared/dmDeliveryReports";
import {
  useOutboxStore,
  startDelivery,
  cancelDelivery,
  previewAttachments,
  autoRetryable,
  type PreparedSend,
  type SendAttempt,
} from "./outboxStore";
import { deliverMessage } from "./shared/messageDelivery";
import {
  encryptFilesForE2EE,
  encryptedEditPayload,
} from "./shared/messageUtils";
import {
  createDMSettingsSlice,
  type DMSettingsSlice,
} from "./slices/dmSettingsSlice";
import {
  createDMWsSlice,
  dmPolicyReads,
  type DMWsSlice,
} from "./slices/dmWsSlice";

/**
 * Bumped by invalidateFetchCache. A fetch that started before the bump decrypted its page under
 * key state that no longer applies — without this it would land on top of the refill and put the
 * placeholders back. Mirrors messageStore.
 */
let cacheGeneration = 0;

/** Disk snapshots and in-memory histories that may have missed socket events. */
const staleChannels = new Set<string>();
const staleReads = new Map<string, Promise<string[] | undefined>>();
let connectionGeneration = 0;

/** A legacy list gives us only second-resolution timestamps. Do not match those
 * against a restored page until its contents have been checked. */
export function inboxLatest(state: DMStore, channel: DMChannelWithUser) {
  if (!channel.last_message && staleChannels.has(channel.id)) return undefined;
  return state.messagesByChannel[channel.id]?.at(-1);
}

const EMPTY_CHANNELS: DMChannelWithUser[] = [];
const EMPTY_MESSAGES: DMMessage[] = [];
const EMPTY_STRINGS: string[] = [];

type DMCoreState = {
  channels: DMChannelWithUser[];
  selectedDMId: string | null;
  messagesByChannel: Record<string, DMMessage[]>;
  hasMoreByChannel: Record<string, boolean>;
  isLoading: boolean;
  listFailed: boolean;
  listRetryable: boolean;
  /** Cached DM settings cannot authorize plaintext while reconnect is refreshing the list. */
  policyPending: boolean;
  /** Per conversation, like messageStore: first page in flight, and an older page in flight. */
  loadingByChannel: Record<string, true>;
  loadingMoreByChannel: Record<string, true>;

  replyingTo: DMMessage | null;
  scrollToMessageId: string | null;

  typingUsers: Record<string, string[]>;

  fetchChannels: (source?: "ready") => Promise<void>;
  selectDM: (channelId: string | null) => void;
  createOrGetChannel: (userId: string) => Promise<string | null>;
  fetchMessages: (channelId: string) => Promise<void>;
  fetchOlderMessages: (channelId: string) => Promise<OlderPageResult>;
  /** Re-fetch the newest page and fold it in — recovers messages a dead socket never delivered */
  /** Only ids confirmed by the newest page, excluding older local scrollback. */
  resyncChannel: (channelId: string) => Promise<string[] | undefined>;
  /** Same contract as messageStore.sendMessage: true once queued, false only when refused up front. */
  sendMessage: (channelId: string, content: string, files?: File[], replyToId?: string, upload?: UploadOptions) => Promise<boolean>;
  /**
   * For a caller with no bubble to watch (inviting friends from a modal): resolves once delivery
   * settled, true only if the server stored it. A failure stays in that conversation's outbox.
   */
  sendMessageAndWait: (channelId: string, content: string) => Promise<boolean>;
  retryPending: (nonce: string) => void;
  discardPending: (nonce: string) => void;
  retryFailedSends: () => void;
  editMessage: (messageId: string, content: string) => Promise<boolean>;
  deleteMessage: (messageId: string) => Promise<boolean>;

  setReplyingTo: (message: DMMessage | null) => void;
  setScrollToMessageId: (id: string | null) => void;

  toggleReaction: (messageId: string, channelId: string, emoji: string) => Promise<void>;

  pinMessage: (channelId: string, messageId: string) => Promise<void>;
  unpinMessage: (channelId: string, messageId: string) => Promise<void>;
  getPinnedMessages: (channelId: string) => Promise<DMMessage[]>;

  searchMessages: (channelId: string, query: string, limit?: number, offset?: number) => Promise<DMSearchResult | null>;

  acceptDMRequest: (channelId: string) => Promise<void>;
  declineDMRequest: (channelId: string) => Promise<void>;

  toggleE2EE: (channelId: string, enabled: boolean) => Promise<boolean>;

  getMessagesForChannel: (channelId: string) => DMMessage[];
  getTypingUsers: (channelId: string) => string[];
  invalidateMessages: (channelId: string) => void;
  invalidateFetchCache: () => void;
  /** Same as messageStore.hydrateConversation. */
  hydrateConversation: (channelId: string, messages: DMMessage[], hasMore: boolean) => void;
  resyncIfStale: (channelId: string) => Promise<void>;
};

export type DMStore = DMCoreState & DMSettingsSlice & DMWsSlice;

/**
 * Whether a DM goes out encrypted, or why it cannot go out. Fails closed like the channel path: an
 * unknown state must not default to plaintext on a conversation that mandates encryption.
 */
function dmSendMode(channel: DMChannelWithUser | undefined): "plaintext" | "e2ee" | { refusal: string } {
  if (typeof channel?.e2ee_enabled !== "boolean") return { refusal: "chat:encryptionStateUnknown" };
  if (!channel.e2ee_enabled) return "plaintext";
  if (!canEncrypt(useE2EEStore.getState()) || !useAuthStore.getState().user?.id) {
    return { refusal: "chat:encryptionRequired" };
  }
  return "e2ee";
}

async function prepareDMSend(
  mode: "plaintext" | "e2ee",
  recipientUserId: string,
  content: string,
  files: File[],
  signal: AbortSignal
): Promise<PreparedSend> {
  if (mode === "plaintext") {
    const thumbs = files.length > 0
      ? await mapWithConcurrency(files, PREVIEW_CONCURRENCY, (file) => buildAttachmentPreview(file, signal))
      : undefined;
    return { thumbs };
  }

  const { localDeviceId } = useE2EEStore.getState();
  const userId = useAuthStore.getState().user?.id;
  if (!localDeviceId || !userId) throw new Error("E2EE device not ready");

  let encrypted: Awaited<ReturnType<typeof encryptFilesForE2EE>> | undefined;
  if (files.length > 0) encrypted = await encryptFilesForE2EE(files, signal);

  // No plaintext fallback on failure: the server refuses unencrypted messages on an encrypted DM.
  const envelopes = await encryptDMMessage(userId, recipientUserId, localDeviceId, encodePayload(content, encrypted?.metas));
  return {
    thumbs: encrypted?.thumbs,
    encrypted: {
      ciphertext: JSON.stringify(envelopes),
      metadata: JSON.stringify({}),
      deviceId: localDeviceId,
      files: encrypted?.files,
      fileMetas: encrypted?.metas,
    },
  };
}

function dmAttempt(nonce: string): SendAttempt {
  return async (ctx) => {
    const entry = useOutboxStore.getState().find(nonce);
    if (entry?.kind !== "dm") return "rejected";
    const { conversationId: channelId, content, files } = entry;
    // Nothing has reached the transport. Preserve eligibility for recovery
    // instead of turning a temporary list outage into a permanent refusal.
    if (entry.sendMode === "plaintext" && useDMStore.getState().policyPending) return "transient";
    const reply = entry.replyToId ?? undefined;
    const channel = () => useDMStore.getState().channels.find((ch) => ch.id === channelId);
    return deliverMessage<DMMessage>(entry, ctx, {
      mode: () => useDMStore.getState().policyPending && !channel()?.e2ee_enabled
        ? { refusal: "chat:encryptionStateUnknown" } : dmSendMode(channel()),
      prepare: (mode) => prepareDMSend(mode, channel()?.other_user.id ?? "", content, files, ctx.signal),
      send: ({ encrypted, thumbs }, upload) => encrypted
        ? dmApi.sendEncryptedDMMessage(channelId, encrypted.ciphertext, encrypted.deviceId, encrypted.metadata,
            encrypted.files, reply, upload, thumbs, nonce)
        : dmApi.sendDMMessage(channelId, content, files, reply, upload, thumbs, nonce),
      persist: (message, sealed) => persistSentPlaintext(message.id, channelId, content, sealed.fileMetas, sealed.ciphertext),
      confirm: (message) => useDMStore.getState().handleDMMessageCreate(message),
    });
  };
}

/** Puts a DM in the outbox; null when it was refused up front, so the composer keeps the text. */
function queueDMSend(channelId: string, content: string, files: File[], replyToId: string | undefined): string | null {
  const state = useDMStore.getState();
  const mode = dmSendMode(state.channels.find((ch) => ch.id === channelId));
  if (typeof mode === "object") {
    useToastStore.getState().addToast("error", i18n.t(mode.refusal));
    return null;
  }

  const nonce = randomId();
  useOutboxStore.getState().add({
    nonce,
    kind: "dm",
    ownerId: useAuthStore.getState().user?.id,
    sendMode: mode,
    conversationId: channelId,
    content,
    files,
    attachments: previewAttachments(files),
    replyToId: replyToId ?? null,
    referencedMessage: referenceFor(state.messagesByChannel[channelId], replyToId),
    createdAt: new Date().toISOString(),
    status: "sending",
    failure: null,
  });
  return nonce;
}

function deliverDM(nonce: string): Promise<void> {
  return startDelivery(nonce, dmAttempt(nonce), () => useOutboxStore.getState().remove(nonce));
}

/** A page reached this app: report its newest message from the other participant. */
function reportNewestReceived(channelId: string, page: DMMessage[]): void {
  const me = useAuthStore.getState().user?.id;
  for (let i = page.length - 1; i >= 0; i--) {
    if (page[i].user_id !== me) {
      reportDMDelivered(channelId, page[i].id);
      return;
    }
  }
}

function referenceFor(messages: DMMessage[] | undefined, replyToId: string | undefined): MessageReference | null {
  if (!replyToId) return null;
  const target = messages?.find((m) => m.id === replyToId);
  return target ? { id: target.id, author: target.author, content: target.content } : null;
}


function retireConversation(channelId: string) {
  forgetConversation("dm", channelId);
  const dm = useDMStore.getState();
  dm.invalidateMessages(channelId);
  if (dm.selectedDMId === channelId) dm.selectDM(null);
  useUIStore.getState().closeDMTab(channelId);
}

export const useDMStore = create<DMStore>((set, get, store) => ({
  ...createDMSettingsSlice(set, get, store),
  ...createDMWsSlice(set, get, store),

  channels: EMPTY_CHANNELS,
  selectedDMId: null,
  messagesByChannel: {},
  hasMoreByChannel: {},
  isLoading: false,
  listFailed: false,
  listRetryable: false,
  policyPending: false,
  loadingByChannel: {},
  loadingMoreByChannel: {},
  replyingTo: null,
  scrollToMessageId: null,
  typingUsers: {},

  fetchChannels: async (source) => {
    if (source === "ready") {
      // No replay on reconnect. A newer live message can hide a gap even when
      // the preview matches. Only open tabs pay for an immediate resync.
      connectionGeneration++;
      staleReads.clear();
      for (const id of Object.keys(get().messagesByChannel)) staleChannels.add(id);
      for (const id of Object.keys(get().loadingByChannel)) staleChannels.add(id);
    }
    set({ isLoading: true, policyPending: source === "ready" || get().policyPending });
    const owner = useAuthStore.getState().user?.id;
    const before = new Map(get().channels.map((ch) => [ch.id, ch]));
    const gen = get().beginUnreadFetch();
    const policy = dmPolicyReads.begin("inbox", "list");
    const res = await dmApi.listDMChannels().catch(() => null);
    const currentRequest = owner === useAuthStore.getState().user?.id && gen === get()._unreadFetchGen;
    const list = currentRequest && res?.success && res.data ? policy.apply(res.data) : null;
    policy.close();
    if (!currentRequest) return;
    if (!list) {
      set({ isLoading: false, listFailed: true, listRetryable: isTransientStatus(res?.httpStatus) });
      get().applyServerUnread(null, gen);
      return;
    }

    // A server that does not send unread_count has not said the conversation is read — it has
    // said nothing. Treating the gap as zero wipes every badge and purges the notification tray.
    const counts: Record<string, number> = {};
    let serverKnows = true;
    for (const ch of list) {
      if (typeof ch.unread_count !== "number") {
        serverKnows = false;
        break;
      }
      if (ch.unread_count > 0) counts[ch.id] = ch.unread_count;
    }

    // Don't roll back activity that arrived over WS while the list was in flight.
    const current = new Map(get().channels.map((ch) => [ch.id, ch]));
    const channels = list.flatMap((snapshot) => {
      const old = before.get(snapshot.id);
      const live = current.get(snapshot.id);
      current.delete(snapshot.id);
      if (old && !live) return [];
      if (live && (old?.last_message !== live.last_message || old?.last_message_at !== live.last_message_at)) {
        return [{ ...snapshot, last_message_at: live.last_message_at, last_message: live.last_message }];
      }
      // A live decrypt can belong to a conversation whose history was never opened.
      const local = live?.last_message;
      const latest = snapshot.last_message;
      if (local?.decrypted && latest?.kind === "encrypted" && local.id === latest.id &&
          local.user_id === latest.user_id && local.edited_at === latest.edited_at) {
        return [{ ...snapshot, last_message: local }];
      }
      return [snapshot];
    });
    for (const ch of current.values()) if (!before.has(ch.id)) channels.push(ch);
    // An inbox refresh can also discover a missing message without a reconnect.
    // Compare revisions, since creation timestamps only resolve whole seconds.
    const missed = new Set<string>();
    for (const { id, last_message: summary } of channels) {
      const held = get().messagesByChannel[id];
      if (!held || !summary || staleChannels.has(id)) continue;
      const tail = held.at(-1);
      if (tail?.id === summary.id && tail.edited_at === summary.edited_at) continue;
      staleChannels.add(id);
      missed.add(id);
    }
    // A failed list says nothing about access. Only a successful refresh can
    // retire conversations that were present in the previous (possibly cached) list.
    const visible = new Set(channels.map((ch) => ch.id));
    const selected = get().selectedDMId;
    if (useUIStore.getState().singleConversation) {
      for (const id of before.keys()) if (!visible.has(id)) useUIStore.getState().closeDMTab(id);
    }
    set({
      channels: sortChannelsByActivity(channels), isLoading: false, listFailed: false, listRetryable: false, policyPending: false,
      selectedDMId: selected && before.has(selected) && !visible.has(selected) ? null : selected,
    });
    get().applyServerUnread(serverKnows ? counts : null, gen);
    if (missed.size) {
      for (const open of getOpenConversations()) {
        if (open.type === "dm" && missed.has(open.channelId)) {
          void get().resyncIfStale(open.channelId).catch(() => {
            // Keep the snapshot stale for the next open.
          });
        }
      }
    }
    // The list is how a freshly connected app learns of messages it has not downloaded: they
    // reached it, so their senders get the double tick now rather than when each is opened.
    void reportDMsDeliveredLatest(
      list
        .filter((ch) => counts[ch.id])
        .map((ch) => ({ id: ch.id, lastMessageAt: ch.last_message_at ?? "" }))
    );
  },

  selectDM: (channelId) => {
    set({ selectedDMId: channelId });
  },

  createOrGetChannel: async (userId) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await dmApi.createDMChannel(userId);
    if (owner !== useAuthStore.getState().user?.id) return null;
    if (res.success && res.data) {
      set((state) => {
        const exists = state.channels.some((ch) => ch.id === res.data!.id);
        if (exists) return state;
        return { channels: sortChannelsByActivity([res.data!, ...state.channels]) };
      });
      return res.data.id;
    }
    return null;
  },

  fetchMessages: async (channelId) => {
    if (staleChannels.has(channelId)) {
      await get().resyncIfStale(channelId);
      return;
    }
    // In flight counts too: two mounts racing each fetched and the slower one overwrote the other.
    if (get().messagesByChannel[channelId] || get().loadingByChannel[channelId]) return;

    // No E2EE gate. Blocking the whole fetch until init was ready meant a plaintext conversation
    // rendered empty for as long as E2EE was still starting — and forever if init ended in error.
    // decryptDMMessages leaves placeholders for what it cannot read yet, and refillAfterKeysReady
    // refetches once the keys land. Matches messageStore.fetchMessages.
    set((state) => ({ loadingByChannel: withFlag(state.loadingByChannel, channelId, true) }));
    const read = dmPages.begin(channelId);
    try {
      const generation = cacheGeneration;
      const res = await dmApi.getDMMessages(channelId, undefined, 50);
      if (!read.pending() || generation !== cacheGeneration) return;
      if (!res.success || !res.data) {
        if (res.httpStatus === 403 || res.httpStatus === 404) retireConversation(channelId);
        return;
      }
      const data = res.data;
      const snapshot = await decryptDMMessages(data.messages ?? [], (id) => generation === cacheGeneration && read.unchanged(id));

      // Invalidated while in flight — this page predates the keys. Let the refill's fetch win.
      if (!read.pending() || generation !== cacheGeneration) return;
      const messages = read.apply(snapshot);

      set((state) => ({
        messagesByChannel: {
          ...state.messagesByChannel,
          [channelId]: messages,
        },
        hasMoreByChannel: {
          ...state.hasMoreByChannel,
          [channelId]: data.has_more,
        },
      }));
      reportNewestReceived(channelId, messages);
    } finally {
      read.close();
      set((state) => ({ loadingByChannel: withFlag(state.loadingByChannel, channelId, false) }));
    }
  },

  resyncChannel: async (channelId) => {
    const connection = connectionGeneration;
    const owner = useAuthStore.getState().user?.id;
    const generation = cacheGeneration;
    const held = get().messagesByChannel[channelId]?.length ?? 0;
    const read = dmPages.begin(channelId);
    const current = () => read.pending() && generation === cacheGeneration &&
      connection === connectionGeneration && owner === useAuthStore.getState().user?.id;
    try {
      const res = await dmApi.getDMMessages(channelId, undefined, resyncLimit(held));
      if (!current()) return;
      if (!res.success || !res.data) {
        if (res.httpStatus === 403 || res.httpStatus === 404) retireConversation(channelId);
        return;
      }
      const data = res.data;

      // Folding placeholders into the held cache would hide real content behind them, and unlike
      // the mount-time fetch there is nothing to invalidate afterwards. Leave the cache alone and
      // let refillAfterKeysReady cover it. Matches messageStore.resyncChannel.
      const raw = data.messages ?? [];
      if (
        useE2EEStore.getState().initStatus !== "ready" &&
        raw.some((m) => m.encryption_version === 1)
      ) {
        return;
      }

      const decrypted = await decryptDMMessages(raw, (id) => generation === cacheGeneration && read.unchanged(id));

      // Keys changed mid-flight — the page would win on id and undo the refill. Same guard as
      // messageStore.resyncChannel.
      if (!current()) return;
      const { messages, replaced, confirmed } = dmPages.latest(
        read, get().messagesByChannel[channelId] ?? [], decrypted, data.has_more === false,
      );
      staleChannels.delete(channelId);

      reportNewestReceived(channelId, messages);

      set((state) => {
        return {
          messagesByChannel: { ...state.messagesByChannel, [channelId]: messages },
          hasMoreByChannel: {
            ...state.hasMoreByChannel,
            [channelId]: replaced ? data.has_more : (state.hasMoreByChannel[channelId] ?? data.has_more),
          },
        };
      });
      return confirmed.map((message) => message.id);
    } finally {
      read.close();
    }
  },

  fetchOlderMessages: async (channelId) => {
    const messages = get().messagesByChannel[channelId];
    if (!messages || messages.length === 0) return "skipped";
    if (!get().hasMoreByChannel[channelId]) return "skipped";
    // Every scroll event near the top calls this. Without the guard each one refetched the same
    // page while the first was in flight: duplicates prepended, and an encrypted page decrypted
    // twice fails — a received message's ratchet key is spent on the first decrypt.
    if (get().loadingMoreByChannel[channelId]) return "skipped";

    set((state) => ({ loadingMoreByChannel: withFlag(state.loadingMoreByChannel, channelId, true) }));
    const read = dmPages.begin(channelId, "older");
    try {
      const generation = cacheGeneration;
      const beforeId = messages[0].id;
      const res = await dmApi.getDMMessages(channelId, beforeId, 50);
      if (!read.pending() || generation !== cacheGeneration) return "skipped";
      if (!res.success || !res.data) {
        const sameCursor = get().messagesByChannel[channelId]?.[0]?.id === beforeId;
        return olderPageFailure(res, sameCursor, () => retireConversation(channelId));
      }
      const data = res.data;
      const snapshot = await decryptDMMessages(data.messages, (id) => generation === cacheGeneration && read.unchanged(id));

      // The keys changed while this was in flight: the page was decrypted under the old ones, and
      // the refill that followed already holds what the conversation shows now.
      if (!read.pending() || generation !== cacheGeneration) return "skipped";
      const decrypted = read.apply(snapshot);

      // Only prepend to the same window. A refetch or deletion can change the cursor.
      const held = get().messagesByChannel[channelId];
      if (held?.[0]?.id !== beforeId) return "skipped";
      set((state) => ({
        messagesByChannel: { ...state.messagesByChannel, [channelId]: [...decrypted, ...held] },
        hasMoreByChannel: { ...state.hasMoreByChannel, [channelId]: data.has_more },
      }));
      return "loaded";
    } finally {
      read.close();
      set((state) => ({ loadingMoreByChannel: withFlag(state.loadingMoreByChannel, channelId, false) }));
    }
  },

  sendMessage: async (channelId, content, files, replyToId) => {
    const nonce = queueDMSend(channelId, content, files ?? [], replyToId);
    if (!nonce) return false;
    void deliverDM(nonce);
    return true;
  },

  sendMessageAndWait: async (channelId, content) => {
    const nonce = queueDMSend(channelId, content, [], undefined);
    if (!nonce) return false;
    await deliverDM(nonce);
    return !useOutboxStore.getState().find(nonce);
  },

  retryPending: (nonce) => {
    void deliverDM(nonce);
  },

  discardPending: (nonce) => {
    if (!cancelDelivery(nonce)) useOutboxStore.getState().remove(nonce);
  },

  retryFailedSends: () => {
    for (const entry of autoRetryable("dm")) get().retryPending(entry.nonce);
  },

  editMessage: async (messageId, content) => {
    const e2eeState = useE2EEStore.getState();

    const editState = get();
    let recipientUserId: string | null = null;
    // undefined until a channel is found — the message may not be cached (edited from search or
    // pins) or the channel list may not have arrived. Defaulting to false attempted a plaintext
    // edit on an encrypted conversation, same fail-open sendMessage was hardened against.
    let editChannelE2EE: boolean | undefined;
    let editChannelId: string | null = null;
    let held: DMMessage | undefined;
    for (const [chId, msgs] of Object.entries(editState.messagesByChannel)) {
      held = msgs.find((m) => m.id === messageId);
      if (held) {
        editChannelId = chId;
        const ch = editState.channels.find((c) => c.id === chId);
        if (ch) {
          recipientUserId = ch.other_user.id;
          editChannelE2EE = ch.e2ee_enabled;
        }
        break;
      }
    }

    if (typeof editChannelE2EE !== "boolean" || (!editChannelE2EE && editState.policyPending)) {
      useToastStore.getState().addToast("error", i18n.t("chat:encryptionStateUnknown"));
      return false;
    }

    if (editChannelE2EE && !canEncrypt(e2eeState)) {
      useToastStore.getState().addToast("error", i18n.t("chat:encryptionRequired"));
      return false;
    }

    if (editChannelE2EE && e2eeState.initStatus === "ready" && e2eeState.localDeviceId) {
      const currentUserId = useAuthStore.getState().user?.id;

      if (recipientUserId && currentUserId) {
        const plaintext = encryptedEditPayload(content, held);
        if (plaintext === null) {
          useToastStore.getState().addToast("error", i18n.t("e2ee:editAttachmentKeysMissing"));
          return false;
        }
        try {
          const envelopes = await encryptDMMessage(
            currentUserId,
            recipientUserId,
            e2eeState.localDeviceId,
            plaintext
          );

          const ciphertext = JSON.stringify(envelopes);
          const metadata = JSON.stringify({});

          const clear = cacheEditPlaintext(messageId, ciphertext, { content, file_keys: held?.e2ee_file_keys });
          try {
            const res = await dmApi.editEncryptedDMMessage(messageId, ciphertext, e2eeState.localDeviceId, metadata);
            if (res.success) {
              await persistSentPlaintext(messageId, editChannelId ?? "", content, held?.e2ee_file_keys, ciphertext)
                .catch(() => { /* Device cache is optional. */ });
            }
            return res.success;
          } finally {
            clear?.();
          }
        } catch (err) {
          console.error("[dmStore] E2EE edit encrypt failed:", err);
          // Same dead path as sendMessage: a plaintext edit on an encrypted DM is refused.
          const editErrMsg = err instanceof Error ? err.message : "";
          if (editErrMsg === "RECIPIENT_NO_KEYS") {
            useToastStore.getState().addToast("error", i18n.t("e2ee:recipientNoKeys"));
            return false;
          }
          useToastStore.getState().addToast("error", i18n.t("e2ee:encryptionFailed"));
          return false;
        }
      }
    }

    const res = await dmApi.editDMMessage(messageId, content);
    return res.success;
  },

  deleteMessage: async (messageId) => {
    const res = await dmApi.deleteDMMessage(messageId);
    return res.success;
  },

  setReplyingTo: (message) => set({ replyingTo: message }),
  setScrollToMessageId: (id) => set({ scrollToMessageId: id }),

  toggleReaction: async (messageId, _channelId, emoji) => {
    await dmApi.toggleDMReaction(messageId, emoji);
  },

  pinMessage: async (_channelId, messageId) => {
    await dmApi.pinDMMessage(messageId);
  },

  unpinMessage: async (_channelId, messageId) => {
    await dmApi.unpinDMMessage(messageId);
  },

  getPinnedMessages: async (channelId) => {
    const res = await dmApi.getDMPinnedMessages(channelId);
    if (res.success && res.data) {
      return res.data;
    }
    return [];
  },

  searchMessages: async (channelId, query, limit = 25, offset = 0) => {
    if (get().policyPending) return null;
    const res = await dmApi.searchDMMessages(channelId, query, limit, offset);
    if (res.success && res.data) {
      return res.data;
    }
    return null;
  },

  acceptDMRequest: async (channelId) => {
    const res = await dmApi.acceptDMRequest(channelId);
    if (res.success) {
      set((state) => ({
        channels: state.channels.map((ch) =>
          ch.id === channelId ? { ...ch, status: "accepted" as const, initiated_by: null } : ch
        ),
      }));
    }
  },

  declineDMRequest: async (channelId) => {
    const res = await dmApi.declineDMRequest(channelId);
    if (res.success) {
      useUIStore.getState().closeDMTab(channelId);
      set((state) => ({
        channels: state.channels.filter((ch) => ch.id !== channelId),
        selectedDMId: state.selectedDMId === channelId ? null : state.selectedDMId,
      }));
    }
  },

  toggleE2EE: async (channelId, enabled) => {
    const owner = useAuthStore.getState().user?.id;
    const policy = dmPolicyReads.begin("inbox", "toggle");
    const res = await dmApi.toggleDME2EE(channelId, enabled).catch(() => null);
    const current = policy.unchanged(channelId) && owner === useAuthStore.getState().user?.id;
    policy.close();
    if (!res) return false;
    if (current && res.success && res.data) {
      get().handleDMChannelUpdate({ id: channelId, e2ee_enabled: enabled });
      if (enabled) {
        useE2EEStore.getState().checkAndPromptRecovery();
      }
    }
    return res.success;
  },

  getMessagesForChannel: (channelId) => {
    return get().messagesByChannel[channelId] ?? EMPTY_MESSAGES;
  },

  getTypingUsers: (channelId) => {
    return get().typingUsers[channelId] ?? EMPTY_STRINGS;
  },

  invalidateMessages: (channelId) => {
    staleChannels.delete(channelId);
    staleReads.delete(channelId);
    dmPages.cancel(channelId);
    set((state) => {
      const rest = { ...state.messagesByChannel };
      const restMore = { ...state.hasMoreByChannel };
      delete rest[channelId];
      delete restMore[channelId];
      return { messagesByChannel: rest, hasMoreByChannel: restMore };
    });
  },

  invalidateFetchCache: () => {
    cacheGeneration++;
    staleChannels.clear();
    staleReads.clear();
    set((state) => ({
      channels: state.channels.map((ch) => ch.last_message?.decrypted ? withoutPreviewBody(ch) : ch),
      messagesByChannel: {},
      hasMoreByChannel: {},
    }));
  },

  hydrateConversation: (channelId, messages, hasMore) => {
    if (get().messagesByChannel[channelId]) return;
    staleChannels.add(channelId);
    set((state) => ({
      messagesByChannel: { ...state.messagesByChannel, [channelId]: messages },
      hasMoreByChannel: { ...state.hasMoreByChannel, [channelId]: hasMore },
    }));
  },

  resyncIfStale: async (channelId) => {
    if (!staleChannels.has(channelId)) return;
    // A sidebar click and the mounted list both request the same page.
    const pending = staleReads.get(channelId);
    if (pending) {
      await pending;
      return;
    }
    const request = get().resyncChannel(channelId);
    staleReads.set(channelId, request);
    try {
      await request;
    } finally {
      if (staleReads.get(channelId) === request) staleReads.delete(channelId);
    }
  },
}));
