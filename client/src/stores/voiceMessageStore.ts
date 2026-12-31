/** Voice messages stay in memory. Leaving a room invalidates even outstanding HTTP responses. */
import { create } from "zustand";
import type { ChatMessage } from "../hooks/useChatContext";
import { snapshots } from "./shared/snapshots";
import { liveMessages } from "./shared/liveMessages";
import { updateDraftReply } from "./shared/draftReply";
import { useAuthStore } from "./authStore";
import { isAppInForeground } from "./appFocusStore";
import { draftKey, useMobileStore } from "./mobileStore";
import { endSends } from "./composerSendStore";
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
  identity: AbortController;
  sessionId?: string;
  ready?: boolean;
};

const ALERT_GAP_MS = 3000;

type VoiceUnread = {
  channelId: string;
  sessionId?: string;
  ids: ReadonlySet<string>;
  lastSoundAt?: number;
};

type VoiceMessageState = {
  unread: VoiceUnread | null;
  observeChat: (id: string) => () => void;
  /** Live arrivals only. Returns whether this arrival should play a sound. */
  noteArrival: (message: VoiceMessage) => boolean;
  messagesByChannel: Record<string, VoiceMessage[]>;
  sessions: Record<string, Session>;
  load: (id: string, older?: boolean) => Promise<boolean>;
  append: (message: VoiceMessage) => void;
  update: (message: VoiceMessage) => void;
  toggleReaction: (id: string, messageId: string, emoji: string) => Promise<boolean>;
  react: (id: string, messageId: string, reactions: ReactionGroup[]) => void;
  remove: (id: string, messageId: string) => void;
  wipeChannel: (id: string) => void;
  send: (id: string, content: string, files?: File[], upload?: UploadOptions, replyToId?: string) => Promise<boolean>;
  edit: (id: string, messageId: string, content: string) => Promise<boolean>;
  del: (id: string, messageId: string) => Promise<boolean>;
};

function merge(older: VoiceMessage[], newer: VoiceMessage[]) {
  const ids = new Set(newer.map((m) => m.id));
  return [...older.filter((m) => !ids.has(m.id)), ...newer];
}

export const useVoiceMessageStore = create<VoiceMessageState>((set, get) => {
  const readers = new Set<{ channel: string }>();
  const writes = snapshots<void>();
  const touched = (id: string, messageId: string) => writes.record(id, undefined, messageId);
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
    const session: Session = previous ?? { identity: new AbortController(), before: "", interactive: false, canManage: false };
    const changes: Change[] = [];
    const loading = api.listVoiceMessages(id, older ? session.before : "", session.identity.signal).catch(() => null).then((res) => {
      const { sessions, messagesByChannel } = get();
      if (sessions[id]?.changes !== changes) return false;
      if (!res?.success || !res.data) {
        set({ sessions: { ...sessions, [id]: session } });
        return false;
      }
      const page = res.data;
      const sessionId = Array.isArray(page) ? undefined : page.session_id;
      const replaced = session.ready && sessionId !== session.sessionId;
      if (replaced) {
        get().wipeChannel(id);
        if (older) {
          const reload = get().load(id);
          get().sessions[id]?.changes?.push(...changes);
          return reload;
        }
      }
      const batch = Array.isArray(page) ? page : page.messages;
      const base = older ? merge(batch, messagesByChannel[id] ?? []) : batch;
      const merged = changes.reduce((list, apply) => apply(list), base);
      const messages = sessionId ? merged.filter((m) => m.session_id === sessionId) : merged;
      const unread = get().unread;
      set({
        unread: unread?.channelId === id && unread.sessionId !== sessionId ? null : unread,
        messagesByChannel: { ...messagesByChannel, [id]: messages },
        sessions: { ...sessions, [id]: {
          identity: replaced ? new AbortController() : session.identity, sessionId, ready: true,
          before: Array.isArray(page) ? "" : page.before,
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
    unread: null,
    observeChat: (channel) => {
      const reader = { channel };
      readers.add(reader);
      const { unread, sessions } = get();
      // Do not acknowledge messages if the first history request failed.
      if (unread?.channelId === channel && unread.ids.size && sessions[channel]?.ready) {
        set({ unread: { ...unread, ids: new Set() } });
      }
      return () => { readers.delete(reader); };
    },
    noteArrival: (msg) => {
      const { channel_id: channelId, session_id: sessionId, id } = msg;
      const { unread, sessions, messagesByChannel } = get();
      if (isAppInForeground() && Array.from(readers).some((r) => r.channel === channelId)) return false;
      const session = sessions[channelId];
      if (session?.ready && sessionId !== session.sessionId) return false;
      // Before the first panel open, the room timer is the only lifetime we know.
      // Session IDs are Unix nanoseconds as strings, room timers are milliseconds.
      const started = useVoiceStore.getState().channelTimers[channelId];
      if (!session?.ready && started && sessionId && sessionId.slice(0, -6) !== String(started)) return false;
      const current = unread?.channelId === channelId && unread.sessionId === sessionId ? unread : null;
      if (current?.ids.has(id) || messagesByChannel[channelId]?.some((m) => m.id === id)) return false;
      const now = performance.now();
      const ring = current?.lastSoundAt === undefined || now - current.lastSoundAt >= ALERT_GAP_MS;
      set({ unread: {
        channelId, sessionId, ids: new Set(current?.ids).add(id),
        lastSoundAt: ring ? now : current?.lastSoundAt,
      } });
      return ring;
    },
    messagesByChannel: {},
    sessions: {},
    load,
    append: (msg) => {
      const session = get().sessions[msg.channel_id];
      if (!session && msg.session_id) return;
      const append: Change = (list) => list.some((m) => m.id === msg.id) ? list : [...list, msg];
      if (msg.session_id && session?.ready && session.sessionId !== msg.session_id) {
        // Only the in-flight snapshot can establish which lifetime this belongs to.
        session.changes?.push(append);
        return;
      }
      liveMessages.add(voiceChatMessage(msg));
      change(msg.channel_id, append);
    },
    update: (msg) => {
      touched(msg.channel_id, msg.id);
      updateDraftReply("voice", msg.channel_id, msg.id, voiceChatMessage(msg));
      change(msg.channel_id, (list) => list.map((m) => {
        if (m.id === msg.id) return { ...msg, reactions: m.reactions ?? msg.reactions };
        return m.reply_to_id === msg.id ? { ...m, referenced_message: { id: msg.id, content: msg.content, author: msg.author } } : m;
      }));
    },
    react: (id, messageId, reactions) => change(id, (list) =>
      list.map((m) => m.id === messageId ? { ...m, reactions } : m)),
    remove: (id, messageId) => {
      const { unread } = get();
      if (unread?.channelId === id && unread.ids.has(messageId)) {
        const ids = new Set(unread.ids);
        ids.delete(messageId);
        set({ unread: { ...unread, ids } });
      }
      touched(id, messageId);
      updateDraftReply("voice", id, messageId, null);
      change(id, (list) => list.filter((m) => m.id !== messageId)
        .map((m) => m.reply_to_id === messageId ? { ...m, referenced_message: null } : m));
    },
    wipeChannel: (id) => {
      writes.cancel(id);
      const user = useAuthStore.getState().user?.id;
      if (user) {
        const key = draftKey(user, "voice", id);
        const mobile = useMobileStore.getState();
        if (mobile.drafts[key]) mobile.updateDraft(key, (d) => ({ ...d, text: "", reply: null, mentions: [] }));
        endSends((one) => one === key);
      }
      const sessions = { ...get().sessions };
      const messagesByChannel = { ...get().messagesByChannel };
      sessions[id]?.identity.abort();
      delete sessions[id];
      delete messagesByChannel[id];
      set((state) => ({ sessions, messagesByChannel, unread: state.unread?.channelId === id ? null : state.unread }));
    },
    send: async (id, content, files, upload, replyToId) => {
      const current = get().sessions[id];
      if (!current?.ready) return false;
      const { identity, sessionId } = current;
      const cancel = new AbortController();
      const abort = () => cancel.abort();
      const signals = [identity.signal, upload?.signal];
      if (signals.some((signal) => signal?.aborted)) return false;
      signals.forEach((signal) => signal?.addEventListener("abort", abort));
      const write = writes.begin(id);
      let res;
      try {
        res = await api.sendVoiceMessage(id, content, files, { ...upload, signal: cancel.signal }, replyToId, sessionId);
        if (!res.success || !res.data || identity !== get().sessions[id]?.identity) return false;
        if (write.unchanged(res.data.id)) get().append(res.data);
        return true;
      } finally {
        write.close();
        signals.forEach((signal) => signal?.removeEventListener("abort", abort));
      }
    },
    edit: async (id, messageId, content) => {
      const identity = get().sessions[id]?.identity;
      if (!identity) return false;
      // A newer local edit also supersedes a previous pending one.
      touched(id, messageId);
      const write = writes.begin(id);
      try {
        const res = await api.editVoiceMessage(id, messageId, content);
        if (!res.success || !res.data || identity !== get().sessions[id]?.identity) return false;
        if (write.unchanged(messageId)) get().update(res.data);
        return true;
      } finally {
        write.close();
      }
    },
    toggleReaction: async (id, messageId, emoji) => {
      const userId = useAuthStore.getState().user?.id;
      const entry = get().messagesByChannel[id]?.find((m) => m.id === messageId);
      const current = get().sessions[id];
      if (!entry || !userId || !current?.interactive) return false;
      const active = !entry.reactions?.some((g) => g.emoji === emoji && g.users.includes(userId));
      const res = await api.setVoiceReaction(id, messageId, emoji, active);
      if (get().sessions[id]?.identity !== current.identity) return true;
      if (!res.success || !res.data) return false;
      const latest = get().messagesByChannel[id]?.find((m) => m.id === messageId);
      if (latest && latest.reactions === entry.reactions) get().react(id, messageId, res.data);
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

export function useVoiceUnread(channelId: string | null) {
  return useVoiceMessageStore(({ unread }) => unread?.channelId === channelId ? unread.ids.size : 0);
}

/** A desktop jump may need older pages. */
export async function loadVoiceHistory(channelId: string, target: string) {
  const get = useVoiceMessageStore.getState;
  const identity = get().sessions[channelId]?.identity;
  while (identity && get().sessions[channelId]?.identity === identity) {
    if (get().messagesByChannel[channelId]?.some((m) => m.id === target)) return true;
    const { loading, before } = get().sessions[channelId];
    if (!loading && !before) return false;
    if (!await (loading ?? get().load(channelId, true))) break;
  }
  return false;
}

// A local leave or a moderator move also ends access when the socket is offline.
useVoiceStore.subscribe((state, previous) => {
  const old = previous.currentVoiceChannelId;
  if (old && old !== state.currentVoiceChannelId) useVoiceMessageStore.getState().wipeChannel(old);
});
