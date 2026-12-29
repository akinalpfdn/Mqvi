/**
 * Message Store — Channel message state management.
 */

import { create } from "zustand";
import i18n from "../i18n";
import * as messageApi from "../api/messages";
import * as reactionApi from "../api/reactions";
import type { UploadOptions } from "../api/client";
import { buildAttachmentPreview } from "../utils/attachmentPreview";
import { mapWithConcurrency } from "../utils/concurrency";
import { PREVIEW_CONCURRENCY } from "../utils/constants";
import { useServerStore, selectServerE2EE } from "./serverStore";
import { useE2EEStore, canEncrypt } from "./e2eeStore";
import { useAuthStore } from "./authStore";
import { useReadStateStore } from "./readStateStore";
import { useToastStore } from "./toastStore";
import { channelSync } from "./channelSync";
import { encryptChannelMessage } from "../crypto/channelEncryption";
import { encodePayload } from "../crypto/e2eePayload";
import { randomId } from "../utils/randomId";
import {
  useOutboxStore,
  startDelivery,
  cancelDelivery,
  previewAttachments,
  autoRetryable,
  type PreparedSend,
  type SendAttempt,
} from "./outboxStore";
import { emptyLists, knownRows, type OlderPageResult } from "./shared/conversationSync";
import { updateDraftReply } from "./shared/draftReply";
import { patchedAuthor } from "./shared/rowChanges";
import { agreeToSendMode, deliverMessage } from "./shared/messageDelivery";
import { useStickerStore } from "./stickerStore";
import type { ChangePosition, Message, MessageReference, ReactionGroup, Sticker } from "../types";
import {
  encryptFilesForE2EE,
  encryptedEditPayload, plaintextEditLosesFiles,
  createTypingHandler,
  type TypingUser,
} from "./shared/messageUtils";

type MessageState = {
  /** channelId -> Message[] */
  messagesByChannel: Record<string, Message[]>;
  hasMoreByChannel: Record<string, boolean>;
  /**
   * Conversations whose first page is in flight, and those loading an older page. Per conversation:
   * one shared flag put the skeleton over every open conversation while any one of them loaded.
   */
  loadingByChannel: Record<string, true>;
  loadingMoreByChannel: Record<string, true>;
  /** Could not be brought up to date and nothing tries again by itself: the reader is told. */
  failedByChannel: Record<string, true>;
  /** The newest live messages of channels whose history is not held. Not a history: there may be gaps. */
  arrivedByChannel: Record<string, Message[]>;
  /** channelId -> who types there, a voice channel's chat included */
  typingUsers: Record<string, TypingUser[]>;

  // ─── Reply State ───
  replyingTo: Message | null;
  scrollToMessageId: string | null;

  // ─── Actions ───
  /** Brings the channel up to date; asks nothing when it already is. */
  fetchMessages: (channelId: string, serverId?: string) => Promise<void>;
  fetchOlderMessages: (channelId: string, serverId?: string) => Promise<OlderPageResult>;
  /** Asks the server even if nothing seems missing. Resolves with the ids it confirmed. */
  resyncChannel: (channelId: string, serverId?: string) => Promise<string[] | undefined>;
  /** Clear fetch cache — forces re-fetch + re-decrypt (E2EE restore) */
  invalidateFetchCache: () => void;
  /**
   * Puts a conversation read from the device cache in place, unverified: the first fetch for it
   * asks the server what changed after `position`.
   */
  hydrateConversation: (channelId: string, messages: Message[], hasMore: boolean, position?: number) => void;
  /**
   * Checks the message can go out, puts it in the outbox and starts delivering it. True once it is
   * queued — delivery reports through the outbox. False only when it was refused up front.
   */
  sendMessage: (channelId: string, content: string, files?: File[], replyToId?: string, serverId?: string, upload?: UploadOptions) => Promise<boolean>;
  /** The same for a sticker, which is a message of its own. */
  sendSticker: (channelId: string, sticker: Sticker, replyToId?: string, serverId?: string) => Promise<boolean>;
  /** Sends a pending message again, under the nonce it already has. */
  retryPending: (nonce: string) => void;
  /** Cancels a pending message, aborting its upload if one is running. */
  discardPending: (nonce: string) => void;
  /** Retries every failed text send that may be retried unattended — after a reconnect. */
  retryFailedSends: () => void;
  editMessage: (messageId: string, content: string, serverId?: string) => Promise<boolean>;
  deleteMessage: (messageId: string, serverId?: string) => Promise<boolean>;

  // ─── Reply Actions ───
  setReplyingTo: (message: Message | null) => void;
  setScrollToMessageId: (id: string | null) => void;

  // ─── Reactions ───
  toggleReaction: (messageId: string, channelId: string, emoji: string, serverId?: string) => Promise<void>;

  // ─── WS Event Handlers ───
  handleMessageCreate: (message: Message) => void;
  handleMessageUpdate: (message: Message) => void;
  handleMessageDelete: (data: { id: string; channel_id: string } & ChangePosition) => void;
  handleTypingStart: (channelId: string, user: TypingUser) => void;
  /** Their message arrived. */
  stopTyping: (channelId: string, userId: string) => void;
  handleReactionUpdate: (data: { message_id: string; channel_id: string; reactions: ReactionGroup[] } & ChangePosition) => void;
  /** Update author info across all cached messages (display_name, avatar change). */
  handleAuthorUpdate: (userId: string, patch: { display_name?: string | null; avatar_url?: string | null }) => void;
};

/** The channel's server is remembered: every later read of it, and its read mark, goes there. */
function inServer(channelId: string, serverId: string | undefined) {
  if (serverId) useReadStateStore.getState().registerChannel(channelId, serverId);
  return channelId;
}

/**
 * Whether a message to this server goes out encrypted, or why it cannot go out at all.
 *
 * The flag is read for the server the message goes to, not the active one: a tab can hold a
 * channel of a non-active server. Unknown state fails closed — guessing "not encrypted" would send
 * plaintext to a server that mandates encryption.
 */
function channelSendMode(serverId: string): "plaintext" | "e2ee" | { refusal: string } {
  const e2ee = selectServerE2EE(serverId)(useServerStore.getState());
  if (e2ee === undefined) return { refusal: "chat:encryptionStateUnknown" };
  if (!e2ee) return "plaintext";
  // Encrypted target, device not ready: refuse rather than fall through to plaintext. The server
  // would reject it anyway, but with the wrong reason.
  if (!canEncrypt(useE2EEStore.getState()) || !useAuthStore.getState().user?.id) {
    return { refusal: "chat:encryptionRequired" };
  }
  return "e2ee";
}

async function prepareChannelSend(
  mode: "plaintext" | "e2ee",
  channelId: string,
  content: string,
  files: File[],
  signal: AbortSignal
): Promise<PreparedSend> {
  if (mode === "plaintext") {
    // Previews are generated here, not in the api layer, so both paths produce them the same way.
    // Non-images and already-small files come back null.
    const thumbs = files.length > 0
      ? await mapWithConcurrency(files, PREVIEW_CONCURRENCY, (file) => buildAttachmentPreview(file, signal))
      : undefined;
    return { thumbs };
  }

  const { localDeviceId } = useE2EEStore.getState();
  const userId = useAuthStore.getState().user?.id;
  // channelSendMode checked both moments ago; they can only have gone with a sign-out.
  if (!localDeviceId || !userId) throw new Error("E2EE device not ready");

  let encrypted: Awaited<ReturnType<typeof encryptFilesForE2EE>> | undefined;
  if (files.length > 0) encrypted = await encryptFilesForE2EE(files, signal);

  const senderKeyMsg = await encryptChannelMessage(
    channelId,
    userId,
    localDeviceId,
    encodePayload(content, encrypted?.metas)
  );
  return {
    thumbs: encrypted?.thumbs,
    encrypted: {
      ciphertext: JSON.stringify(senderKeyMsg),
      metadata: JSON.stringify({ distribution_id: senderKeyMsg.distributionId }),
      deviceId: localDeviceId,
      files: encrypted?.files,
      fileMetas: encrypted?.metas,
    },
  };
}

function channelAttempt(nonce: string): SendAttempt {
  return async (ctx) => {
    const entry = useOutboxStore.getState().find(nonce);
    if (entry?.kind !== "channel" || !entry.serverId) return "rejected";
    const { serverId, conversationId: channelId, content, files, sticker } = entry;
    const reply = entry.replyToId ?? undefined;
    return deliverMessage<Message>(entry, ctx, {
      mode: () => channelSendMode(serverId),
      prepare: (mode) => prepareChannelSend(mode, channelId, content, files, ctx.signal),
      send: ({ encrypted, thumbs }, upload) => encrypted
        ? messageApi.sendEncryptedMessage(serverId, channelId, encrypted.ciphertext, encrypted.deviceId,
            encrypted.metadata, encrypted.files, reply, upload, thumbs, nonce)
        : messageApi.sendMessage(serverId, channelId, content, files, reply, upload, thumbs, nonce, sticker?.id),
      confirm: (message) => useMessageStore.getState().handleMessageCreate(message),
    });
  };
}

function deliverChannel(nonce: string): void {
  void startDelivery(nonce, channelAttempt(nonce), () => useOutboxStore.getState().remove(nonce));
}

function referenceFor(messages: Message[] | undefined, replyToId: string | undefined): MessageReference | null {
  if (!replyToId) return null;
  const target = messages?.find((m) => m.id === replyToId);
  return target ? { id: target.id, author: target.author, content: target.content, sticker: !!target.sticker } : null;
}

/** Puts a message in the outbox and starts delivering it. False when it was refused up front. */
function queueChannelSend(
  channelId: string, serverId: string | null, replyToId: string | undefined,
  { content = "", files = [], sticker }: { content?: string; files?: File[]; sticker?: Sticker },
): boolean {
  if (!serverId) return false;

  // Refused here, before anything is queued, so the composer keeps what the user wrote. The
  // attempt checks again: encryption state can change while a message waits its turn.
  const mode = channelSendMode(serverId);
  if (typeof mode === "object") {
    useToastStore.getState().addToast("error", i18n.t(mode.refusal));
    return false;
  }
  if (sticker && mode === "e2ee") {
    useToastStore.getState().addToast("error", i18n.t("chat:stickerNotEncrypted"));
    return false;
  }

  const nonce = randomId();
  useOutboxStore.getState().add({
    nonce,
    kind: "channel",
    ownerId: useAuthStore.getState().user?.id,
    sendMode: mode,
    conversationId: channelId,
    serverId,
    content,
    sticker,
    files,
    attachments: previewAttachments(files),
    replyToId: replyToId ?? null,
    referencedMessage: referenceFor(knownRows(useMessageStore.getState())[channelId], replyToId),
    createdAt: new Date().toISOString(),
    status: "sending",
    failure: null,
  });
  deliverChannel(nonce);
  return true;
}

export const useMessageStore = create<MessageState>((set, get) => ({
  ...emptyLists,
  typingUsers: {},
  replyingTo: null,
  scrollToMessageId: null,

  invalidateFetchCache: () => channelSync.forgetAll(),
  hydrateConversation: (channelId, messages, hasMore, position) => channelSync.restore(channelId, messages, hasMore, position),
  fetchMessages: (channelId, serverId) => channelSync.makeCurrent(inServer(channelId, serverId)),
  resyncChannel: (channelId, serverId) => channelSync.readLatest(inServer(channelId, serverId)),
  fetchOlderMessages: (channelId, serverId) => channelSync.readOlder(inServer(channelId, serverId)),

  sendMessage: async (channelId, content, files, replyToId, explicitServerId?) =>
    queueChannelSend(channelId, explicitServerId ?? useServerStore.getState().activeServerId, replyToId, { content, files }),

  sendSticker: async (channelId, sticker, replyToId, explicitServerId?) =>
    queueChannelSend(channelId, explicitServerId ?? useServerStore.getState().activeServerId, replyToId, { sticker }),

  retryPending: (nonce) => {
    const serverId = useOutboxStore.getState().find(nonce)?.serverId;
    if (!serverId) return;
    void agreeToSendMode(nonce, channelSendMode(serverId)).then((agreed) => {
      if (agreed) deliverChannel(nonce);
    });
  },

  discardPending: (nonce) => {
    // A running attempt finishes the discard through its cancel path, once it has stopped.
    if (!cancelDelivery(nonce)) useOutboxStore.getState().remove(nonce);
  },

  retryFailedSends: () => {
    for (const entry of autoRetryable("channel")) deliverChannel(entry.nonce);
  },

  editMessage: async (messageId, content, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return false;

    // E2EE encrypted edit
    const e2eeState = useE2EEStore.getState();
    // Same rules as sendMessage: the flag comes from the server being edited in, and an unknown
    // state refuses rather than rewriting an encrypted message as plaintext.
    const editServerE2EE = selectServerE2EE(serverId)(useServerStore.getState());
    if (editServerE2EE === undefined) {
      useToastStore.getState().addToast("error", i18n.t("chat:encryptionStateUnknown"));
      return false;
    }
    if (editServerE2EE && !canEncrypt(e2eeState)) {
      useToastStore.getState().addToast("error", i18n.t("chat:encryptionRequired"));
      return false;
    }
    if (editServerE2EE && e2eeState.initStatus === "ready" && e2eeState.localDeviceId) {
      const currentUserId = useAuthStore.getState().user?.id;
      // Find which channel this message belongs to
      const allChannels = knownRows(get());
      let channelId: string | null = null;
      let held: Message | undefined;
      for (const [chId, msgs] of Object.entries(allChannels)) {
        held = msgs.find((m) => m.id === messageId);
        if (held) {
          channelId = chId;
          break;
        }
      }

      if (currentUserId && channelId) {
        const plaintext = encryptedEditPayload(content, held);
        if (plaintext === null) {
          useToastStore.getState().addToast("error", i18n.t("e2ee:editAttachmentKeysMissing"));
          return false;
        }
        try {
          const senderKeyMsg = await encryptChannelMessage(
            channelId,
            currentUserId,
            e2eeState.localDeviceId,
            plaintext
          );
          const ciphertext = JSON.stringify(senderKeyMsg);
          const metadata = JSON.stringify({
            distribution_id: senderKeyMsg.distributionId,
          });

          const res = await messageApi.editEncryptedMessage(
            serverId,
            messageId,
            ciphertext,
            e2eeState.localDeviceId,
            metadata
          );
          return res.success;
        } catch (err) {
          console.error("[messageStore] E2EE edit encryption failed:", err);
          useToastStore.getState().addToast("error", i18n.t("e2ee:encryptionFailed"));
          return false;
        }
      }
    }

    const target = Object.values(knownRows(get())).flat().find((m) => m.id === messageId);
    if (plaintextEditLosesFiles(target)) {
      useToastStore.getState().addToast("error", i18n.t("chat:editEncryptedFiles"));
      return false;
    }
    const res = await messageApi.editMessage(serverId, messageId, content);
    return res.success;
  },

  deleteMessage: async (messageId, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return false;
    const res = await messageApi.deleteMessage(serverId, messageId);
    return res.success;
  },

  // ─── Reply Actions ───

  setReplyingTo: (message) => set({ replyingTo: message }),

  /** One-shot: UI scrolls to message and highlights, then resets to null. */
  setScrollToMessageId: (id) => set({ scrollToMessageId: id }),

  // ─── Reactions ───

  /** No optimistic update — WS event will update via handleReactionUpdate. */
  toggleReaction: async (messageId, _channelId, emoji, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return;
    await reactionApi.toggleReaction(serverId, messageId, emoji);
  },

  // ─── WebSocket Event Handlers ───

  handleMessageCreate: (message) => {
    const { channel_id: channelId, user_id: userId } = message;
    get().stopTyping(channelId, userId);
    channelSync.created(channelId, message);

    // This device's own send is stored now — its pending copy goes, whichever of response and
    // echo got here first. Only the author's nonce: nobody else can confirm our outbox.
    if (message.user_id === useAuthStore.getState().user?.id) {
      if (message.client_nonce) useOutboxStore.getState().remove(message.client_nonce);
      if (message.sticker) useStickerStore.getState().used(message.sticker.id);
    }
  },

  handleMessageUpdate: (message) => {
    updateDraftReply("channel", message.channel_id, message.id, message);
    channelSync.edited(message.channel_id, message);
  },

  handleMessageDelete: (data) => {
    updateDraftReply("channel", data.channel_id, data.id, null);
    channelSync.removed(data.channel_id, data.id, data);
  },

  /** Auto-cleared after 5s if no new typing event arrives. */
  handleTypingStart: createTypingHandler(set),

  stopTyping: (channelId, userId) => {
    const typing = get().typingUsers[channelId];
    if (!typing?.some((u) => u.id === userId)) return;
    set((state) => ({ typingUsers: { ...state.typingUsers, [channelId]: typing.filter((u) => u.id !== userId) } }));
  },

  /** Backend sends full reaction list after each toggle — direct replace, no client merge. */
  handleReactionUpdate: (data) =>
    channelSync.reacted(data.channel_id, data.message_id, data.reactions, data),

  handleAuthorUpdate: (userId, patch) => channelSync.decorate(null, patchedAuthor(userId, patch)),
}));
