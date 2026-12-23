import { dmPages, olderPageFailure, type OlderPageResult } from "./shared/messagePages";
import { create } from "zustand";
import { withSessionLock } from "../crypto/sessionLock";
import i18n from "../i18n";
import * as dmApi from "../api/dm";
import type { DMSearchResult } from "../api/dm";
import { isTransientStatus, UPLOAD_ABORTED, type UploadOptions } from "../api/client";
import { buildAttachmentPreview } from "../utils/attachmentPreview";
import { recoveryRetry } from "../utils/recoveryRetry";
import { mapWithConcurrency } from "../utils/concurrency";
import { PREVIEW_CONCURRENCY } from "../utils/constants";
import type { APIResponse, DMChannelWithUser, DMMessage, MessageReference } from "../types";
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
import { isE2EESettled } from "./shared/e2eeStatus";
import { keepClientNonces, keepReadText, resyncLimit, withFlag } from "../utils/messageSync";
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

/**
 * Bumped by invalidateFetchCache. A fetch that started before the bump decrypted its page under
 * key state that no longer applies — without this it would land on top of the refill and put the
 * placeholders back. Mirrors messageStore. It decides what is shown, never what is stored: text
 * whose ratchet key is already spent stays right, and can never be decrypted again.
 */
let cacheGeneration = 0;

/** Disk snapshots and in-memory histories that may have missed socket events. */
const staleChannels = new Set<string>();
const latestReads = new Map<string, { request: Promise<string[] | undefined>; abort: () => void }>();
let listRead: AbortController | undefined;
let syncGeneration = 0;

/** Callers retire the read first (generation, sync or dmPages), so its abort is not a failure. */
function dropLatestRead(id: string) {
  latestReads.get(id)?.abort();
  latestReads.delete(id);
}

function isOpenDM(id: string) {
  return getOpenConversations().some(tab => tab.type === "dm" && tab.channelId === id);
}

// One retry budget per open conversation, shared by mount, resume and reconnect.
const historyRetries = new Map<string, ReturnType<typeof recoveryRetry>>();

function stopHistoryRetry(id: string) {
  historyRetries.get(id)?.cancel();
  historyRetries.delete(id);
}

function historyFailed(id: string, failure: APIResponse) {
  if (failure.httpStatus === 403 || failure.httpStatus === 404) return retireConversation(id);
  if (failure.code === UPLOAD_ABORTED || !isTransientStatus(failure.httpStatus)) {
    stopHistoryRetry(id);
    return;
  }
  retryHistory(id);
}

function retryHistory(id: string) {
  const owner = useAuthStore.getState().user?.id;
  staleChannels.add(id);
  if (!owner || !isOpenDM(id)) return stopHistoryRetry(id);
  const retry = historyRetries.get(id) ?? recoveryRetry();
  if (!retry.schedule(() => {
    if (owner !== useAuthStore.getState().user?.id || !isOpenDM(id)) {
      stopHistoryRetry(id);
      if (!latestReads.has(id)) setHistoryLoading(id, false);
      return;
    }
    void useDMStore.getState().fetchMessages(id);
  })) return stopHistoryRetry(id);
  historyRetries.set(id, retry);
}

function matchesPreview(message: DMMessage | undefined, preview: NonNullable<DMChannelWithUser["last_message"]>) {
  return message?.id === preview.id && (message.edited_at ?? null) === (preview.edited_at ?? null);
}

function historyLoaded(id: string, messages: DMMessage[]) {
  // Check the current revision on every attempt, after replaying socket
  // changes. A deletion replaces or clears the preview we were waiting for.
  const latest = useDMStore.getState().channels.find(channel => channel.id === id)?.last_message;
  if (latest && !messages.some(message => matchesPreview(message, latest))) {
    staleChannels.add(id);
    retryHistory(id);
    return;
  }
  staleChannels.delete(id);
  stopHistoryRetry(id);
}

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
  /** Start of the last socket-driven inbox and open-tab refresh. */
  _socketReadyAt: number;
  /** Per conversation, like messageStore: first page in flight, and an older page in flight. */
  loadingByChannel: Record<string, true>;
  loadingMoreByChannel: Record<string, true>;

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

/** Something true to show: messages, or an empty conversation the inbox does not contradict. */
function hasHistory(id: string) {
  const { messagesByChannel, channels } = useDMStore.getState();
  const held = messagesByChannel[id];
  return !!held && (held.length > 0 || !channels.find(channel => channel.id === id)?.last_message);
}

function setHistoryLoading(id: string, loading: boolean) {
  useDMStore.setState(state => !!state.loadingByChannel[id] === loading ? state :
    { loadingByChannel: withFlag(state.loadingByChannel, id, loading) });
}

// A socket echo can carry the same envelope as an in-flight page. The
// conversation lock covers lookup, decryption and persistence in both paths.
export async function receiveEncryptedDM(
  message: DMMessage, receive: (valid: () => boolean) => Promise<void>,
) {
  const owner = useAuthStore.getState().user?.id;
  const read = dmPages.beginReceive(message.dm_channel_id);
  // Not the key generation: the socket delivers this once. Dropping it over a key refresh would
  // lose the badge and, with the ratchet key spent, the text itself.
  const valid = () => owner === useAuthStore.getState().user?.id && read.unchanged(message.id);
  try {
    await withSessionLock("dm-history:" + message.dm_channel_id, async () => {
      if (valid()) await receive(valid);
    });
  } finally {
    read.close();
  }
}

// Newer HTTP requests may overtake an obsolete connection. Once decryption
// starts, finish its cache transaction before another page reads those keys.
// This lock is per conversation, separate from the per-device Signal lock.
function decryptHistory(
  id: string, messages: DMMessage[], current: () => boolean, read: ReturnType<typeof dmPages.begin>,
) {
  return withSessionLock("dm-history:" + id, async () => {
    if (!current()) return;
    const owner = useAuthStore.getState().user?.id;
    // Started under this owner, so finish and store it even if the keys are refreshed meanwhile.
    const owned = (messageId: string) => owner === useAuthStore.getState().user?.id && read.unchanged(messageId);
    return decryptDMMessages(messages, owned, owner);
  });
}

async function loadLatestDM(channelId: string, superseded: AbortSignal): Promise<string[] | undefined> {
  const sync = syncGeneration;
  const owner = useAuthStore.getState().user?.id;
  const generation = cacheGeneration;
  const get = useDMStore.getState;
  const held = get().messagesByChannel[channelId]?.length ?? 0;
  const read = dmPages.begin(channelId);
  // A reconnect or a key refresh makes the snapshot stale for display. Neither
  // revokes what decryptHistory already read and stores.
  const current = () => read.pending() && sync === syncGeneration && generation === cacheGeneration &&
    owner === useAuthStore.getState().user?.id;
  try {
    const res = await dmApi.getDMMessages(channelId, undefined, resyncLimit(held), superseded);
    if (!current()) return;
    if (!res.success || !res.data) {
      historyFailed(channelId, res);
      return;
    }
    const data = res.data;
    // Never replace readable history with placeholders. On the first page
    // show plaintext now and let refillAfterKeysReady fill encrypted rows.
    const raw = data.messages ?? [];
    if (get().messagesByChannel[channelId]?.length && !isE2EESettled(useE2EEStore.getState().initStatus) &&
        raw.some(m => m.encryption_version === 1)) return;

    const opened = await decryptHistory(channelId, raw, current, read);
    if (!opened || !current()) return;
    // A live tail can overlap a full page even when a gap separates
    // it from the previous window. Only keep scrollback if we already
    // held the page's oldest row. Otherwise page back from that row.
    const previous = get().messagesByChannel[channelId] ?? [];
    const decrypted = keepReadText(previous, opened);
    const gap = data.has_more && decrypted.length > 0 && !previous.some(m => m.id === decrypted[0].id);
    const { messages, replaced, confirmed } = dmPages.latest(
      read, gap ? [] : previous, gap ? keepClientNonces(previous, decrypted) : decrypted, data.has_more === false,
    );
    historyLoaded(channelId, messages);
    useDMStore.setState(state => ({
      messagesByChannel: { ...state.messagesByChannel, [channelId]: messages },
      hasMoreByChannel: {
        ...state.hasMoreByChannel,
        [channelId]: replaced ? data.has_more : (state.hasMoreByChannel[channelId] ?? data.has_more),
      },
    }));
    reportNewestReceived(channelId, messages);
    return confirmed.map(message => message.id);
  } finally {
    read.close();
  }
}

// Start the gap before navigation mounts the conversation. The batched
// inbox request can then join the mount's read, even if it already finished.
export function beginDMRefresh() {
  syncGeneration++;
  for (const id of historyRetries.keys()) stopHistoryRetry(id);
  for (const id of latestReads.keys()) dropLatestRead(id);
  const state = useDMStore.getState();
  for (const id of Object.keys(state.messagesByChannel)) staleChannels.add(id);
  for (const id of Object.keys(state.loadingByChannel)) {
    staleChannels.add(id);
    if (!isOpenDM(id)) setHistoryLoading(id, false);
  }
  return syncGeneration;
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
  _socketReadyAt: -Infinity,
  loadingByChannel: {},
  loadingMoreByChannel: {},
  replyingTo: null,
  scrollToMessageId: null,
  typingUsers: {},

  fetchChannels: async (source, preparedSync) => {
    if (source === "ready" || (source === "resume" && preparedSync !== syncGeneration)) beginDMRefresh();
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
      const sync = syncGeneration;
      const open = getOpenConversations().filter(tab => tab.type === "dm");
      void mapWithConcurrency(open, 4, async ({ channelId }) => {
        if (sync !== syncGeneration || owner !== useAuthStore.getState().user?.id || !isOpenDM(channelId)) return;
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
      if (staleChannels.has(id) && (source === "ready" || latestReads.has(id) || historyRetries.has(id))) continue;
      staleChannels.add(id);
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

  fetchMessages: async (channelId) => {
    if (staleChannels.has(channelId) || !get().messagesByChannel[channelId]) {
      await get().resyncChannel(channelId);
    }
  },

  resyncChannel: (channelId) => {
    // Every newest-page caller, including socket ready and the gallery,
    // joins the same request until a new connection or wake invalidates it.
    const pending = latestReads.get(channelId);
    if (pending) return pending.request;
    const superseded = new AbortController();
    const request = loadLatestDM(channelId, superseded.signal).finally(() => {
      if (latestReads.get(channelId)?.request !== request) return;
      latestReads.delete(channelId);
      if (!historyRetries.has(channelId) || hasHistory(channelId)) setHistoryLoading(channelId, false);
    });
    latestReads.set(channelId, { request, abort: () => superseded.abort() });
    if (!hasHistory(channelId)) setHistoryLoading(channelId, true);
    return request;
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
    const owner = useAuthStore.getState().user?.id;
    const generation = cacheGeneration;
    const valid = () => generation === cacheGeneration && owner === useAuthStore.getState().user?.id && read.pending();
    try {
      const beforeId = messages[0].id;
      const res = await dmApi.getDMMessages(channelId, beforeId, 50);
      if (!valid()) return "skipped";
      if (!res.success || !res.data) {
        const sameCursor = get().messagesByChannel[channelId]?.[0]?.id === beforeId;
        return olderPageFailure(res, sameCursor, () => retireConversation(channelId));
      }
      const data = res.data;
      // A newer page may already have filled this window, including
      // edits. Check the cursor inside the lock, before reading any keys.
      const sameWindow = () => valid() && get().messagesByChannel[channelId]?.[0]?.id === beforeId;
      const snapshot = await decryptHistory(channelId, data.messages, sameWindow, read);
      if (!snapshot || !valid()) return "skipped";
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
      if (valid()) {
        set(state => ({ loadingMoreByChannel: withFlag(state.loadingMoreByChannel, channelId, false) }));
      }
      read.close();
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

  invalidateMessages: (channelId) => {
    stopHistoryRetry(channelId);
    staleChannels.delete(channelId);
    dmPages.cancel(channelId);
    dropLatestRead(channelId);
    setHistoryLoading(channelId, false);
    set((state) => {
      const rest = { ...state.messagesByChannel };
      const restMore = { ...state.hasMoreByChannel };
      delete rest[channelId];
      delete restMore[channelId];
      return { messagesByChannel: rest, hasMoreByChannel: restMore,
        loadingMoreByChannel: withFlag(state.loadingMoreByChannel, channelId, false) };
    });
  },

  invalidateFetchCache: () => {
    cacheGeneration++;
    for (const id of historyRetries.keys()) stopHistoryRetry(id);
    staleChannels.clear();
    for (const id of latestReads.keys()) dropLatestRead(id);
    set((state) => ({
      channels: state.channels.map((ch) => ch.last_message?.decrypted ? withoutPreviewBody(ch) : ch),
      messagesByChannel: {},
      hasMoreByChannel: {},
      loadingByChannel: {},
      loadingMoreByChannel: {},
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
    await get().resyncChannel(channelId);
  },
}));
