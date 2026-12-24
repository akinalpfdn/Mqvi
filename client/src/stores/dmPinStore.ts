/** Pinned messages of DMs. Read when a panel opens, then kept current by dmSync and the pin events. */
import { create } from "zustand";
import { getDMPinnedMessages } from "../api/dm";
import type { DMMessage } from "../types";
import { useAuthStore } from "./authStore";
import { pinnedLists } from "./shared/pinnedLists";
import { isConversationOnScreen } from "./uiStore";

type DMPinState = {
  /** DM channel id -> pinned messages, newest message first */
  pins: Record<string, DMMessage[]>;
  fetchPins: (channelId: string) => Promise<void>;
  /** Asks again for a list that could not be read. */
  fetchOwedPins: (channelId: string) => Promise<void>;
  /** A panel asked for the list, whether it has come or not. */
  isInUse: (channelId: string) => boolean;
  addPin: (channelId: string, message: DMMessage) => void;
  dropPins: (channelId: string, messageIds: string[]) => void;
  updatePins: (channelId: string, messages: DMMessage[]) => void;
};

export const useDMPinStore = create<DMPinState>((set, get) => {
  const lists = pinnedLists<DMMessage, DMMessage>({
    messageId: (pin) => pin.id,
    messageOf: (pin) => pin,
    withMessage: (_pin, message) => message,
    insert: (pins, pin) => [...pins, pin].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    owner: () => useAuthStore.getState().user?.id,
    isOnScreen: (channelId) => isConversationOnScreen("dm", channelId),
  }, set);
  return {
    pins: {},
    fetchPins: (channelId) => lists.read(channelId, () => getDMPinnedMessages(channelId)),
    fetchOwedPins: lists.readOwed,
    isInUse: (channelId) => channelId in get().pins || lists.isOwed(channelId),
    addPin: lists.add,
    dropPins: lists.drop,
    updatePins: lists.update,
  };
});
