/**
 * Pin Store — Message pinning state management.
 *
 * Stable empty ref (EMPTY_PINS) prevents infinite re-renders in selectors.
 */

import { create } from "zustand";
import { getPins, pinMessage, unpinMessage } from "../api/pins";
import { useServerStore } from "./serverStore";
import { snapshots } from "./shared/snapshots";
import type { PinnedMessage } from "../types";

/** Stable empty ref for selectors */
const EMPTY_PINS: PinnedMessage[] = [];

const withPin = (pinned: PinnedMessage) => (pins: PinnedMessage[]) =>
  pins.some((p) => p.message_id === pinned.message_id) ? pins : [pinned, ...pins];

const withoutPins = (messageIds: string[]) => (pins: PinnedMessage[]) =>
  pins.some((p) => messageIds.includes(p.message_id)) ? pins.filter((p) => !messageIds.includes(p.message_id)) : pins;

/** Pins that change while the list is being read go on top of the answer. */
const pinReads = snapshots<PinnedMessage[]>();

type PinState = {
  /** channelId -> PinnedMessage[] */
  pins: Record<string, PinnedMessage[]>;
  isLoading: boolean;

  fetchPins: (channelId: string, serverId?: string) => Promise<void>;
  pin: (channelId: string, messageId: string, serverId?: string) => Promise<boolean>;
  unpin: (channelId: string, messageId: string, serverId?: string) => Promise<boolean>;

  // ─── WS Event Handlers ───
  handleMessagePin: (pinned: PinnedMessage) => void;
  handleMessageUnpin: (data: { message_id: string; channel_id: string }) => void;
  /** Unpinned, or deleted together with their messages. */
  dropPins: (channelId: string, messageIds: string[]) => void;

  getPinsForChannel: (channelId: string) => PinnedMessage[];
  isMessagePinned: (channelId: string, messageId: string) => boolean;
};

export const usePinStore = create<PinState>((set, get) => ({
  pins: {},
  isLoading: false,

  fetchPins: async (channelId, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return;
    set({ isLoading: true });
    const read = pinReads.begin(channelId);
    try {
      const res = await getPins(serverId, channelId);
      if (!res.success || !res.data || !read.pending()) return;
      const pins = read.apply(res.data);
      set((state) => ({ pins: { ...state.pins, [channelId]: pins } }));
    } finally {
      read.close();
      set({ isLoading: false });
    }
  },

  pin: async (channelId, messageId, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return false;
    const res = await pinMessage(serverId, channelId, messageId);
    // State updated via WS event
    return res.success;
  },

  unpin: async (channelId, messageId, explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return false;
    const res = await unpinMessage(serverId, channelId, messageId);
    return res.success;
  },

  handleMessagePin: (pinned) => {
    pinReads.record(pinned.channel_id, withPin(pinned));
    set((state) => {
      const held = state.pins[pinned.channel_id] ?? EMPTY_PINS;
      const next = withPin(pinned)(held);
      return next === held ? state : { pins: { ...state.pins, [pinned.channel_id]: next } };
    });
  },

  handleMessageUnpin: (data) => get().dropPins(data.channel_id, [data.message_id]),

  dropPins: (channelId, messageIds) => {
    const drop = withoutPins(messageIds);
    pinReads.record(channelId, drop);
    set((state) => {
      const held = state.pins[channelId] ?? EMPTY_PINS;
      const next = drop(held);
      return next === held ? state : { pins: { ...state.pins, [channelId]: next } };
    });
  },

  getPinsForChannel: (channelId) => {
    return get().pins[channelId] ?? EMPTY_PINS;
  },

  isMessagePinned: (channelId, messageId) => {
    const channelPins = get().pins[channelId];
    if (!channelPins) return false;
    return channelPins.some((p) => p.message_id === messageId);
  },
}));
