import { updateDraftReply } from "../shared/draftReply";
import { snapshots } from "../shared/snapshots";
import type { StateCreator } from "zustand";
import type { ChangePosition, DMChannelWithUser, DMMessage, DMPeerMark, DMPeerMarkEvent, DMPreview, ReactionGroup } from "../../types";
import { useUIStore } from "../uiStore";
import { createTypingHandler, type TypingUser } from "../shared/messageUtils";
import { patchedAuthor, pinned, removed } from "../shared/rowChanges";
import { isCovered, ticked, type Tick } from "../shared/peerMarks";
import { previewOf, resolvePreview } from "../shared/dmPreview";
import { sortChannelsByActivity } from "../shared/dmSort";
import { useAuthStore } from "../authStore";
import { useOutboxStore } from "../outboxStore";
import { useStickerStore } from "../stickerStore";
import { useDMPinStore } from "../dmPinStore";
import { dmSync } from "../dmSync";
import type { DMStore } from "../dmStore";

export type DMWsSlice = {
  /**
   * How far the other participant has received and read each conversation. Kept, not just applied: the other app can
   * report before this device's own send is confirmed, and the inbox shows conversations whose messages are not held.
   */
  deliveredMarks: Record<string, DMPeerMark>;
  readMarks: Record<string, DMPeerMark>;
  /** The other participant's app received the conversation this far: double tick on own messages. */
  handleDMDelivered: (mark: DMPeerMarkEvent) => void;
  /** They read it this far, and both sides share their reads: blue tick on own messages. */
  handleDMReadReceipt: (mark: DMPeerMarkEvent) => void;
  /** The same from the conversation list, for what was reported while this app was not connected. */
  takePeerMarks: (channels: DMChannelWithUser[]) => void;
  handleDMChannelCreate: (channel: DMChannelWithUser) => void;
  handleDMMessageCreate: (message: DMMessage) => void;
  handleDMMessageUpdate: (message: DMMessage) => void;
  handleDMMessageDelete: (data: { id: string; dm_channel_id: string } & ChangePosition) => void;
  /** Rows a read just brought up to date: the preview follows them, unless it names a message they do not have yet. */
  followRows: (channelId: string, rows: DMMessage[], deleted: string[]) => void;
  handleDMReactionUpdate: (data: { dm_message_id: string; dm_channel_id: string; reactions: ReactionGroup[] } & ChangePosition) => void;
  handleDMTypingStart: (channelId: string, user: TypingUser) => void;
  handleDMMessagePin: (data: { dm_channel_id: string; message: DMMessage } & ChangePosition) => void;
  handleDMMessageUnpin: (data: { dm_channel_id: string; message_id: string } & ChangePosition) => void;
  handleDMSettingsUpdate: (data: { dm_channel_id: string; action: string }) => void;
  handleDMChannelUpdate: (channel: Pick<DMChannelWithUser, "id" | "e2ee_enabled">) => void;
  handleDMChannelStatusChange: (data: { dm_channel_id: string; status: "accepted" | "pending"; initiated_by: string | null }) => void;
  handleDMRequestAccept: (data: { dm_channel_id: string }) => void;
  handleDMRequestDecline: (data: { dm_channel_id: string }) => void;
  handleDMAuthorUpdate: (userId: string, patch: { display_name?: string | null; avatar_url?: string | null }) => void;
};

// Even a repeated value may supersede an older list or toggle response.
export const dmPolicyReads = snapshots<DMChannelWithUser[]>();

/** Creation times count whole seconds: what tells the preview from the other messages of its second. */
type PreviewTie = {
  /** Where the log has its create. A preview from the list comes without. */
  place?: number;
  /** For messages without a place: the IDs already seen in that second, never their content. */
  seen: Set<string>;
};
const previewTies = new WeakMap<NonNullable<DMChannelWithUser["last_message"]>, PreviewTie>();

/** Whether these rows hold something newer than the preview: a later message, or a later edit of it. */
function isOutdated(preview: DMPreview, rows: DMMessage[]) {
  const at = rows.findIndex((m) => m.id === preview.id);
  if (at === -1) return false;
  if (at < rows.length - 1) return true;
  const { edited_at: edited } = rows[at];
  return !!edited && (!preview.edited_at || Date.parse(edited) > Date.parse(preview.edited_at));
}

const MARKS = { delivered: "deliveredMarks", read: "readMarks" } as const;

/** Marks can come out of order; an older one still ticks the rows it covers. */
function takeMarks(tick: Tick, marks: DMPeerMarkEvent[], set: (change: (state: DMStore) => Partial<DMStore>) => void) {
  if (marks.length === 0) return;
  set((state) => {
    const latest = { ...state[MARKS[tick]] };
    for (const { dm_channel_id: id, message_id, created_at } of marks) {
      if (latest[id] && Date.parse(latest[id].created_at) > Date.parse(created_at)) continue;
      latest[id] = { message_id, created_at };
    }
    return { [MARKS[tick]]: latest };
  });
  const me = useAuthStore.getState().user?.id;
  for (const mark of marks) dmSync.decorate(mark.dm_channel_id, ticked(mark, tick, me));
}

export const createDMWsSlice: StateCreator<
  DMStore,
  [],
  [],
  DMWsSlice
> = (set, get) => ({
  deliveredMarks: {},
  readMarks: {},

  handleDMDelivered: (mark) => takeMarks("delivered", [mark], set),
  handleDMReadReceipt: (mark) => takeMarks("read", [mark], set),
  takePeerMarks: (channels) => {
    takeMarks("delivered", channels.flatMap(({ id, peer_delivered: mark }) => mark ? { ...mark, dm_channel_id: id } : []), set);
    takeMarks("read", channels.flatMap(({ id, peer_read: mark }) => mark ? { ...mark, dm_channel_id: id } : []), set);
  },

  handleDMChannelCreate: (channel) => {
    set((state) => {
      if (state.channels.some((ch) => ch.id === channel.id)) return state;
      return { channels: sortChannelsByActivity([channel, ...state.channels]) };
    });
  },

  handleDMMessageCreate: (incoming) => {
    // This device's own send, confirmed after the other app already reported it.
    const id = incoming.dm_channel_id;
    const own = incoming.user_id === useAuthStore.getState().user?.id;
    const message = {
      ...incoming,
      ...(own && isCovered(incoming, get().deliveredMarks[id]) ? { delivered: true } : {}),
      ...(own && isCovered(incoming, get().readMarks[id]) ? { read: true } : {}),
    };
    // The preview looks at the rows before this message is one of them.
    set((state) => {
      const updatedChannels = state.channels.map((ch) => {
        if (ch.id !== message.dm_channel_id) return ch;
        if (ch.last_message_at && Date.parse(ch.last_message_at) > Date.parse(message.created_at)) return ch;
        const last = ch.last_message;
        const tied = last && ch.last_message_at && Date.parse(ch.last_message_at) === Date.parse(message.created_at);
        const { place, seen }: PreviewTie = last && tied
          ? previewTies.get(last) ?? { seen: new Set([last.id]) } : { seen: new Set() };
        const isEarlier = place !== undefined && message.change_seq !== undefined && message.change_seq < place;
        if (tied && last.id !== message.id && (isEarlier || seen.has(message.id) ||
          state.messagesByChannel[ch.id]?.some((m) => m.id === message.id))) return ch;
        // REST confirmation and WS echo can arrive in either order. A placeholder
        // or a late original must not overwrite an already decoded or edited copy.
        const preview = previewOf(message);
        if (last?.id === message.id && (last.edited_at ||
            (preview.kind === "encrypted" && last.kind !== "encrypted"))) return ch;
        previewTies.set(preview, { place: message.change_seq, seen: seen.add(message.id) });
        return { ...ch, last_message_at: message.created_at, last_message: preview };
      });
      const sortedChannels = sortChannelsByActivity(updatedChannels);

      const typingUsers = { ...state.typingUsers };
      if (typingUsers[message.dm_channel_id]) {
        typingUsers[message.dm_channel_id] = typingUsers[message.dm_channel_id].filter(
          (u) => u.id !== message.user_id
        );
      }

      return { channels: sortedChannels, typingUsers };
    });
    dmSync.created(message.dm_channel_id, message);

    // Only the author's nonce: nobody else can confirm this device's outbox.
    if (own) {
      if (incoming.client_nonce) useOutboxStore.getState().remove(incoming.client_nonce);
      if (incoming.sticker) useStickerStore.getState().used(incoming.sticker.id);
    }
  },

  handleDMMessageUpdate: (message) => {
    updateDraftReply("dm", message.dm_channel_id, message.id, message);
    set((state) => ({
      channels: state.channels.map((ch) => {
        if (ch.id !== message.dm_channel_id) return ch;
        const last = resolvePreview(ch, state.messagesByChannel[ch.id]?.at(-1));
        if (last?.id !== message.id) return ch;
        const preview = previewOf(message);
        const tie = ch.last_message && previewTies.get(ch.last_message);
        if (tie) previewTies.set(preview, tie);
        return { ...ch, last_message: preview };
      }),
    }));
    dmSync.edited(message.dm_channel_id, message);
  },

  handleDMMessageDelete: (data) => {
    updateDraftReply("dm", data.dm_channel_id, data.id, null);
    const channelId = data.dm_channel_id;
    const state = get();
    const channel = state.channels.find((ch) => ch.id === channelId);
    const held = state.messagesByChannel[channelId];
    const last = channel && resolvePreview(channel, held?.at(-1));
    const wasLast = last?.id === data.id;
    const previous = wasLast && held?.at(-1)?.id === data.id ? removed<DMMessage>(data.id)(held).at(-1) : undefined;
    if (wasLast) {
      set({
        channels: sortChannelsByActivity(state.channels.map((ch) => ch.id === channelId
          ? { ...ch, last_message: previous && previewOf(previous), last_message_at: previous?.created_at ?? null }
          : ch)),
      });
    }
    dmSync.removed(channelId, data.id, data);
    // An unopened conversation has no local predecessor. Refresh the list, never its history.
    if (wasLast && !previous) void get().fetchChannels();
  },

  followRows: (channelId, rows, deleted) => {
    const { channels } = get();
    const channel = channels.find((ch) => ch.id === channelId);
    if (!channel) return;
    const last = channel.last_message;
    const newest = rows.at(-1);
    if (last ? !deleted.includes(last.id) && !isOutdated(last, rows) : !newest) return;
    set({
      channels: sortChannelsByActivity(channels.map((ch) => ch === channel
        ? { ...ch, last_message: newest && previewOf(newest), last_message_at: newest?.created_at ?? null }
        : ch)),
    });
  },

  handleDMReactionUpdate: (data) => {
    dmSync.reacted(data.dm_channel_id, data.dm_message_id, data.reactions, data);
  },

  handleDMTypingStart: createTypingHandler(set),

  handleDMMessagePin: (data) => {
    useDMPinStore.getState().addPin(data.dm_channel_id, data.message);
    dmSync.changed(data.dm_channel_id, data, pinned(data.message.id, true));
  },

  handleDMMessageUnpin: (data) => {
    useDMPinStore.getState().dropPins(data.dm_channel_id, [data.message_id]);
    dmSync.changed(data.dm_channel_id, data, pinned(data.message_id, false));
  },

  handleDMSettingsUpdate: (data) => {
    const { dm_channel_id, action } = data;

    switch (action) {
      case "hidden":
        set((state) => ({
          channels: state.channels.filter((ch) => ch.id !== dm_channel_id),
          selectedDMId: state.selectedDMId === dm_channel_id ? null : state.selectedDMId,
        }));
        break;

      case "unhidden":
        get().fetchChannels();
        break;

      case "pinned":
        set((state) => ({
          channels: sortChannelsByActivity(
            state.channels.map((ch) =>
              ch.id === dm_channel_id ? { ...ch, is_pinned: true } : ch
            )
          ),
        }));
        break;

      case "unpinned":
        set((state) => ({
          channels: sortChannelsByActivity(
            state.channels.map((ch) =>
              ch.id === dm_channel_id ? { ...ch, is_pinned: false } : ch
            )
          ),
        }));
        break;

      case "muted":
        set((state) => ({
          channels: state.channels.map((ch) =>
            ch.id === dm_channel_id ? { ...ch, is_muted: true } : ch
          ),
        }));
        break;

      case "unmuted":
        set((state) => ({
          channels: state.channels.map((ch) =>
            ch.id === dm_channel_id ? { ...ch, is_muted: false } : ch
          ),
        }));
        break;
    }
  },

  handleDMChannelUpdate: (channel) => {
    dmPolicyReads.record("inbox", (channels) => channels.map((ch) =>
      ch.id === channel.id ? { ...ch, e2ee_enabled: channel.e2ee_enabled } : ch
    ), channel.id);
    set((state) => ({
      channels: state.channels.map((ch) =>
        ch.id === channel.id ? { ...ch, ...channel } : ch
      ),
    }));
  },

  handleDMChannelStatusChange: (data) => {
    set((state) => ({
      channels: state.channels.map((ch) =>
        ch.id === data.dm_channel_id ? { ...ch, status: data.status, initiated_by: data.initiated_by } : ch
      ),
    }));
  },

  handleDMRequestAccept: (data) => {
    set((state) => ({
      channels: state.channels.map((ch) =>
        ch.id === data.dm_channel_id ? { ...ch, status: "accepted" as const, initiated_by: null } : ch
      ),
    }));
  },

  handleDMRequestDecline: (data) => {
    useUIStore.getState().closeDMTab(data.dm_channel_id);
    set((state) => ({
      channels: state.channels.filter((ch) => ch.id !== data.dm_channel_id),
      selectedDMId: state.selectedDMId === data.dm_channel_id ? null : state.selectedDMId,
    }));
  },

  handleDMAuthorUpdate: (userId, patch) => {
    dmSync.decorate(null, patchedAuthor(userId, patch));
    set((state) => state.channels.some((ch) => ch.other_user?.id === userId)
      ? {
          channels: state.channels.map((ch) =>
            ch.other_user?.id === userId ? { ...ch, other_user: { ...ch.other_user, ...patch } } : ch),
        }
      : state);
  },
});
