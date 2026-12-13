/** Voice messages stay in memory. Leaving a room invalidates even outstanding HTTP responses. */
import { create } from "zustand";
import type { ChatMessage } from "../hooks/useChatContext";
import { liveMessages } from "./shared/liveMessages";
import { useAuthStore } from "./authStore";
import { draftKey, useMobileStore } from "./mobileStore";
import { useVoiceStore } from "./voiceStore";
import * as api from "../api/voiceMessages";
import type { UploadOptions } from "../api/client";
import type { ReactionGroup, VoiceMessage } from "../types";

// Keep the same row object across appends. Only a live create should animate.
const adapted = new WeakMap<VoiceMessage, ChatMessage>();
export function voiceChatMessage(m: VoiceMessage): ChatMessage {
  const cached = adapted.get(m);
  if (cached) return cached;
  const message: ChatMessage = {
    ...m, reply_to_id: m.reply_to_id ?? null, referenced_message: m.referenced_message ?? null,
    is_pinned: false, attachments: m.attachments ?? [], reactions: m.reactions ?? [],
    mentions: m.content?.includes("<@") ? Array.from(m.content.matchAll(/<@([a-z0-9]+)>/gi), (hit) => hit[1]) : undefined,
    role_mentions: m.content?.includes("<@&") ? Array.from(m.content.matchAll(/<@&([a-z0-9]+)>/gi), (hit) => hit[1]) : undefined,
  };
  adapted.set(m, message);
  return message;
}

type Change = (messages: VoiceMessage[]) => VoiceMessage[];
type Session = {
  before: string;
  interactive: boolean;
  canManage: boolean;
  loading?: Promise<boolean>;
  changes?: Change[];
  identity: object;
};

type VoiceMessageState = {
  messagesByChannel: Record<string, VoiceMessage[]>;
  sessions: Record<string, Session>;
  load: (id: string, older?: boolean) => Promise<boolean>;
  append: (message: VoiceMessage) => void;
  update: (message: VoiceMessage) => void;
  react: (id: string, messageId: string, reactions: ReactionGroup[]) => void;
  remove: (id: string, messageId: string) => void;
  wipeChannel: (id: string) => void;
  send: (id: string, content: string, files?: File[], upload?: UploadOptions, replyToId?: string) => Promise<boolean>;
  edit: (id: string, messageId: string, content: string) => Promise<boolean>;
  del: (id: string, messageId: string) => Promise<boolean>;
};

function updateReply(id: string, messageId: string, reply: ChatMessage | null) {
  const owner = useAuthStore.getState().user?.id;
  if (!owner) return;
  const key = draftKey(owner, "voice", id);
  const mobile = useMobileStore.getState();
  if (mobile.drafts[key]?.reply?.id === messageId) mobile.updateDraft(key, (draft) => ({ ...draft, reply }));
}

function merge(older: VoiceMessage[], newer: VoiceMessage[]) {
  const ids = new Set(newer.map((m) => m.id));
  return [...older.filter((m) => !ids.has(m.id)), ...newer];
}

export const useVoiceMessageStore = create<VoiceMessageState>((set, get) => {
  // A snapshot may arrive after an edit, deletion or new message from the socket.
  function change(id: string, apply: Change) {
    const { sessions, messagesByChannel } = get();
    sessions[id]?.changes?.push(apply);
    set({ messagesByChannel: { ...messagesByChannel, [id]: apply(messagesByChannel[id] ?? []) } });
  }

  function load(id: string, older = false): Promise<boolean> {
    const previous = get().sessions[id];
    if (previous?.loading) return previous.loading;
    if (older && !previous?.before) return Promise.resolve(true);
    const session = previous ?? { identity: {}, before: "", interactive: false, canManage: false };
    const changes: Change[] = [];
    const loading = api.listVoiceMessages(id, older ? session.before : "").then((res) => {
      const { sessions, messagesByChannel } = get();
      if (sessions[id]?.changes !== changes) return false;
      if (!res.success || !res.data) {
        set({ sessions: { ...sessions, [id]: session } });
        return false;
      }
      const page = res.data;
      const batch = Array.isArray(page) ? page : page.messages;
      const base = older ? merge(batch, messagesByChannel[id] ?? []) : batch;
      const messages = changes.reduce((list, apply) => apply(list), base);
      set({
        messagesByChannel: { ...messagesByChannel, [id]: messages },
        sessions: { ...sessions, [id]: {
          identity: session.identity, before: Array.isArray(page) ? "" : page.before,
          interactive: !Array.isArray(page),
          canManage: older ? session.canManage : !Array.isArray(page) && page.can_manage_messages,
        } },
      });
      return true;
    });
    set({ sessions: { ...get().sessions, [id]: { ...session, changes, loading } } });
    return loading;
  }

  return {
    messagesByChannel: {},
    sessions: {},
    load,
    append: (msg) => {
      liveMessages.add(voiceChatMessage(msg));
      change(msg.channel_id, (list) => list.some((m) => m.id === msg.id) ? list : [...list, msg]);
    },
    update: (msg) => {
      updateReply(msg.channel_id, msg.id, voiceChatMessage(msg));
      change(msg.channel_id, (list) => list.map((m) => {
        if (m.id === msg.id) return { ...msg, reactions: m.reactions ?? msg.reactions };
        return m.reply_to_id === msg.id ? { ...m, referenced_message: { id: msg.id, content: msg.content, author: msg.author } } : m;
      }));
    },
    react: (id, messageId, reactions) => change(id, (list) =>
      list.map((m) => m.id === messageId ? { ...m, reactions } : m)),
    remove: (id, messageId) => {
      updateReply(id, messageId, null);
      change(id, (list) => list.filter((m) => m.id !== messageId)
        .map((m) => m.reply_to_id === messageId ? { ...m, referenced_message: null } : m));
    },
    wipeChannel: (id) => {
      const user = useAuthStore.getState().user?.id;
      if (user) {
        const key = draftKey(user, "voice", id);
        const mobile = useMobileStore.getState();
        if (mobile.drafts[key]) mobile.updateDraft(key, (d) => ({ ...d, text: "", reply: null, mentions: [] }));
      }
      const sessions = { ...get().sessions };
      const messagesByChannel = { ...get().messagesByChannel };
      delete sessions[id];
      delete messagesByChannel[id];
      set({ sessions, messagesByChannel });
    },
    send: async (id, content, files, upload, replyToId) => {
      const identity = get().sessions[id]?.identity;
      const res = await api.sendVoiceMessage(id, content, files, upload, replyToId);
      if (!res.success || !res.data || identity !== get().sessions[id]?.identity) return false;
      get().append(res.data);
      return true;
    },
    edit: async (id, messageId, content) => {
      const identity = get().sessions[id]?.identity;
      const res = await api.editVoiceMessage(id, messageId, content);
      if (!res.success || !res.data || identity !== get().sessions[id]?.identity) return false;
      get().update(res.data);
      return true;
    },
    del: async (id, messageId) => {
      const identity = get().sessions[id]?.identity;
      const res = await api.deleteVoiceMessage(id, messageId);
      if (!res.success || identity !== get().sessions[id]?.identity) return false;
      get().remove(id, messageId);
      return true;
    },
  };
});

/** Only a jump outside the loaded window or a session-wide search needs older pages. */
export async function loadVoiceHistory(channelId: string, target?: string) {
  const get = useVoiceMessageStore.getState;
  const identity = get().sessions[channelId]?.identity;
  while (identity && get().sessions[channelId]?.identity === identity) {
    if (target && get().messagesByChannel[channelId]?.some((m) => m.id === target)) return true;
    const { loading, before } = get().sessions[channelId];
    if (!loading && !before) return !target;
    if (!await (loading ?? get().load(channelId, true))) break;
  }
  return false;
}

// A local leave or a moderator move also ends access when the socket is offline.
useVoiceStore.subscribe((state, previous) => {
  const old = previous.currentVoiceChannelId;
  if (old && old !== state.currentVoiceChannelId) useVoiceMessageStore.getState().wipeChannel(old);
});
