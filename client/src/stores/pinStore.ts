/**
 * Pin Store — Message pinning state management.
 *
 * Stable empty ref (EMPTY_PINS) prevents infinite re-renders in selectors.
 */

import { create } from "zustand";
import { getPins, pinMessage, unpinMessage } from "../api/pins";
import { useAuthStore } from "./authStore";
import { useServerStore } from "./serverStore";
import { pinnedLists } from "./shared/pinnedLists";
import { isConversationOnScreen } from "./uiStore";
import type { Message, PinnedMessage } from "../types";

/** Stable empty ref for selectors */
const EMPTY_PINS: PinnedMessage[] = [];

type PinState = {
  /** channelId -> PinnedMessage[] */
  pins: Record<string, PinnedMessage[]>;

  fetchPins: (channelId: string, serverId?: string) => Promise<void>;
  /** Asks again for a list that could not be read. */
  fetchOwedPins: (channelId: string) => Promise<void>;
  pin: (channelId: string, messageId: string, serverId?: string) => Promise<boolean>;
  unpin: (channelId: string, messageId: string, serverId?: string) => Promise<boolean>;

  // ─── WS Event Handlers ───
  handleMessagePin: (pinned: PinnedMessage) => void;
  handleMessageUnpin: (data: { message_id: string; channel_id: string }) => void;

  // ─── Changes of the messages themselves ───
  dropPins: (channelId: string, messageIds: string[]) => void;
  updatePins: (channelId: string, messages: Message[]) => void;

  getPinsForChannel: (channelId: string) => PinnedMessage[];
  isMessagePinned: (channelId: string, messageId: string) => boolean;
};

export const usePinStore = create<PinState>((set, get) => {
  const lists = pinnedLists<PinnedMessage, Message>({
    messageId: (pin) => pin.message_id,
    messageOf: (pin) => pin.message,
    withMessage: (pin, message) => ({ ...pin, message }),
    insert: (pins, pin) => [pin, ...pins],
    owner: () => useAuthStore.getState().user?.id,
    isOnScreen: (channelId) => isConversationOnScreen("text", channelId),
  }, set);

  return {
    pins: {},

    fetchPins: async (channelId, explicitServerId?) => {
      const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
      if (serverId) await lists.read(channelId, () => getPins(serverId, channelId));
    },
    fetchOwedPins: lists.readOwed,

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

    handleMessagePin: (pinned) => lists.add(pinned.channel_id, pinned),
    handleMessageUnpin: (data) => lists.drop(data.channel_id, [data.message_id]),

    dropPins: lists.drop,
    updatePins: lists.update,

    getPinsForChannel: (channelId) => {
      return get().pins[channelId] ?? EMPTY_PINS;
    },

    isMessagePinned: (channelId, messageId) => {
      const channelPins = get().pins[channelId];
      if (!channelPins) return false;
      return channelPins.some((p) => p.message_id === messageId);
    },
  };
});
