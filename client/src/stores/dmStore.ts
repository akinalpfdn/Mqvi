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
  persistSentPlaintext,
  cacheEditPlaintext,
} from "../crypto/dmEncryption";
import { encodePayload } from "../crypto/e2eePayload";
import { randomId } from "../utils/randomId";
import { reportDMsDeliveredLatest } from "./shared/dmDeliveryReports";
import {
  useOutboxStore,
  startDelivery,
  cancelDelivery,
  previewAttachments,
  autoRetryable,
  type PreparedSend,
  type SendAttempt,
} from "./outboxStore";
import { emptyLists, type OlderPageResult } from "./shared/conversationSync";
import { beginDMRefresh, currentDMRefresh, dmSync, isOpenDM, matchesPreview } from "./dmSync";
import { agreeToSendMode, deliverMessage } from "./shared/messageDelivery";
import {
  encryptFilesForE2EE,
  encryptedEditPayload, plaintextEditLosesFiles,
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

let listRead: AbortController | undefined;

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
  /** Start of the last socket-driven inbox and open-tab refresh. */
  _socketReadyAt: number;
  /** Per conversation, like messageStore: first page in flight, and an older page in flight. */
  loadingByChannel: Record<string, true>;
  loadingMoreByChannel: Record<string, true>;
  /** Could not be brought up to date and nothing tries again by itself: the reader is told. */
  failedByChannel: Record<string, true>;

  replyingTo: DMMessage | null;
  scrollToMessageId: string | null;

  typingUsers: Record<string, string[]>;

  fetchChannels: (source?: "ready" | "resume", preparedSync?: number) => Promise<void>;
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
  hydrateConversation: (channelId: string, messages: DMMessage[], hasMore: boolean, position?: number) => void;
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

/** A cached "off" is not an answer while the list is still being confirmed. */
function confirmedSendMode(channelId: string) {
  const { channels, policyPending } = useDMStore.getState();
  const channel = channels.find((ch) => ch.id === channelId);
  return policyPending && !channel?.e2ee_enabled ? { refusal: "chat:encryptionStateUnknown" } : dmSendMode(channel);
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
      mode: () => confirmedSendMode(channelId),
      prepare: (mode) => prepareDMSend(mode, channel()?.other_user.id ?? "", content, files, ctx.signal),
      send: ({ encrypted, thumbs }, upload) => encrypted
        ? dmApi.sendEncryptedDMMessage(channelId, encrypted.ciphertext, encrypted.deviceId, encrypted.metadata,
            encrypted.files, reply, upload, thumbs, nonce)
        : dmApi.sendDMMessage(channelId, content, files, reply, upload, thumbs, nonce),
      persist: (message, sealed) => persistSentPlaintext(message.id, channelId, content, sealed.fileMetas, sealed.ciphertext, message.user_id),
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

function referenceFor(messages: DMMessage[] | undefined, replyToId: string | undefined): MessageReference | null {
  if (!replyToId) return null;
  const target = messages?.find((m) => m.id === replyToId);
  return target ? { id: target.id, author: target.author, content: target.content } : null;
}

export const useDMStore = create<DMStore>((set, get, store) => ({
  ...createDMSettingsSlice(set, get, store),
  ...createDMWsSlice(set, get, store),

  channels: EMPTY_CHANNELS,
  selectedDMId: null,
  ...emptyLists,
  isLoading: false,
  listFailed: false,
  listRetryable: false,
  policyPending: false,
  _socketReadyAt: -Infinity,
  replyingTo: null,
  scrollToMessageId: null,
  typingUsers: {},

  fetchChannels: async (source, preparedSync) => {
    if (source === "ready" || (source === "resume" && preparedSync !== currentDMRefresh())) beginDMRefresh();
    set(source === "ready"
      ? { isLoading: true, policyPending: true, _socketReadyAt: performance.now() }
      : { isLoading: true });
    const owner = useAuthStore.getState().user?.id;
    const before = new Map(get().channels.map((ch) => [ch.id, ch]));
    const gen = get().beginUnreadFetch();
    const policy = dmPolicyReads.begin("inbox", "list");
    if (source === "resume") {
      // Socket ready has its own open-conversation pass. A native resume
      // must also cover a gap hidden by a newer live message or a failed list.
      const sync = currentDMRefresh();
      const open = getOpenConversations().filter(tab => tab.type === "dm");
      void mapWithConcurrency(open, 4, async ({ channelId }) => {
        if (sync !== currentDMRefresh() || owner !== useAuthStore.getState().user?.id || !isOpenDM(channelId)) return;
        try {
          await get().fetchMessages(channelId);
        } catch (err) {
          console.warn("[dm] resume failed", err);
        }
      });
    }
    // beginUnreadFetch above already retired the previous list.
    listRead?.abort();
    const superseded = listRead = new AbortController();
    const res = await dmApi.listDMChannels(superseded.signal).catch(() => null);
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
      if (!held || !summary) continue;
      const tail = held.at(-1);
      if (matchesPreview(tail, summary)) continue;
      if (dmSync.isBehind(id) && (source === "ready" || dmSync.isRecovering(id))) continue;
      dmSync.markBehind(id);
      missed.add(id);
    }
    // A failed list says nothing about access. Only a successful refresh can
    // retire conversations that were present in the previous (possibly cached) list.
    const visible = new Set(channels.map((ch) => ch.id));
    const selected = get().selectedDMId;
    set({
      channels: sortChannelsByActivity(channels), isLoading: false, listFailed: false, listRetryable: false, policyPending: false,
      selectedDMId: selected && before.has(selected) && !visible.has(selected) ? null : selected,
    });
    // Publish the winning list before closing hidden tabs. A pending
    // notification can open its target before automatic navigation fires.
    if (useUIStore.getState().singleConversation) {
      for (const id of before.keys()) if (!visible.has(id)) useUIStore.getState().closeDMTab(id);
    }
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

  fetchMessages: (channelId) => dmSync.makeCurrent(channelId),
  resyncChannel: (channelId) => dmSync.readLatest(channelId),
  fetchOlderMessages: (channelId) => dmSync.readOlder(channelId),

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
    const channelId = useOutboxStore.getState().find(nonce)?.conversationId;
    if (!channelId) return;
    void agreeToSendMode(nonce, confirmedSendMode(channelId)).then((agreed) => {
      if (agreed) void deliverDM(nonce);
    });
  },

  discardPending: (nonce) => {
    if (!cancelDelivery(nonce)) useOutboxStore.getState().remove(nonce);
  },

  retryFailedSends: () => {
    for (const entry of autoRetryable("dm")) void deliverDM(entry.nonce);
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
              await persistSentPlaintext(messageId, editChannelId ?? "", content, held?.e2ee_file_keys,
                ciphertext, currentUserId, res.data?.edited_at ?? undefined)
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

    if (plaintextEditLosesFiles(held)) {
      useToastStore.getState().addToast("error", i18n.t("chat:editEncryptedFiles"));
      return false;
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
    }
    return res.success;
  },

  getMessagesForChannel: (channelId) => {
    return get().messagesByChannel[channelId] ?? EMPTY_MESSAGES;
  },

  getTypingUsers: (channelId) => {
    return get().typingUsers[channelId] ?? EMPTY_STRINGS;
  },

  invalidateMessages: (channelId) => dmSync.forget(channelId),

  invalidateFetchCache: () => {
    dmSync.forgetAll();
    set((state) => ({
      channels: state.channels.map((ch) => ch.last_message?.decrypted ? withoutPreviewBody(ch) : ch),
    }));
  },

  hydrateConversation: (channelId, messages, hasMore, position) => dmSync.restore(channelId, messages, hasMore, position),

  resyncIfStale: async (channelId) => {
    if (dmSync.isBehind(channelId)) await dmSync.readLatest(channelId);
  },
}));
