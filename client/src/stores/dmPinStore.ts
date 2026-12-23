/** Pinned messages of DMs. Read when a panel opens, then kept current by dmSync and the pin events. */
import { create } from "zustand";
import { getDMPinnedMessages } from "../api/dm";
import type { DMMessage } from "../types";
import { pinnedLists } from "./shared/pinnedLists";

type DMPinState = {
  /** DM channel id -> pinned messages, newest message first */
  pins: Record<string, DMMessage[]>;
  fetchPins: (channelId: string) => Promise<void>;
  addPin: (channelId: string, message: DMMessage) => void;
  dropPins: (channelId: string, messageIds: string[]) => void;
  updatePins: (channelId: string, messages: DMMessage[]) => void;
};

export const useDMPinStore = create<DMPinState>((set) => {
  const lists = pinnedLists<DMMessage, DMMessage>({
    messageId: (pin) => pin.id,
    messageOf: (pin) => pin,
    withMessage: (_pin, message) => message,
    insert: (pins, pin) => [...pins, pin].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
  }, set);
  return {
    pins: {},
    fetchPins: (channelId) => lists.read(channelId, () => getDMPinnedMessages(channelId)),
    addPin: lists.add,
    dropPins: lists.drop,
    updatePins: lists.update,
  };
});
