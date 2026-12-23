/** The pinned messages of each conversation: what a channel's list and a DM's have in common. */
import type { APIResponse, ChangePosition } from "../../types";
import { snapshots } from "./snapshots";

type PinnedMessageCopy = { id: string } & ChangePosition;
type Lists<P> = { pins: Record<string, P[]> };

type PinKind<P, M> = {
  messageId: (pin: P) => string;
  /** The held copy; a pin can outlive what it points to in an answer. */
  messageOf: (pin: P) => M | undefined;
  withMessage: (pin: P, message: M) => P;
  /** A new pin at the place the server's list gives it. */
  insert: (pins: P[], pin: P) => P[];
};

export function pinnedLists<P, M extends PinnedMessageCopy>(
  kind: PinKind<P, M>, set: (patch: (state: Lists<P>) => Lists<P>) => void,
) {
  /** Pins that change while the list is being read go on top of the answer. */
  const reads = snapshots<P[]>();

  function change(channelId: string, apply: (pins: P[]) => P[]) {
    reads.record(channelId, apply);
    set((state) => {
      const held = state.pins[channelId] ?? [];
      const next = apply(held);
      return next === held ? state : { pins: { ...state.pins, [channelId]: next } };
    });
  }

  /** An event can come after an answer that already holds a later edit. */
  const isOlder = (message: M, held: M | undefined) =>
    held?.change_seq !== undefined && message.change_seq !== undefined && message.change_seq < held.change_seq;

  return {
    async read(channelId: string, ask: () => Promise<APIResponse<P[]>>): Promise<void> {
      const read = reads.begin(channelId);
      try {
        const res = await ask();
        if (!res.success || !res.data || !read.pending()) return;
        const pins = read.apply(res.data);
        set((state) => ({ pins: { ...state.pins, [channelId]: pins } }));
      } finally {
        read.close();
      }
    },
    add(channelId: string, pin: P) {
      change(channelId, (pins) =>
        pins.some((held) => kind.messageId(held) === kind.messageId(pin)) ? pins : kind.insert(pins, pin));
    },
    /** Unpinned, or deleted together with their messages. */
    drop(channelId: string, messageIds: string[]) {
      const isDropped = (pin: P) => messageIds.includes(kind.messageId(pin));
      change(channelId, (pins) => (pins.some(isDropped) ? pins.filter((pin) => !isDropped(pin)) : pins));
    },
    /** Edited messages; those that are not pinned are ignored. */
    update(channelId: string, messages: M[]) {
      const editOf = (pin: P) => messages.find((message) =>
        message.id === kind.messageId(pin) && !isOlder(message, kind.messageOf(pin)));
      change(channelId, (pins) => pins.some(editOf)
        ? pins.map((pin) => {
            const message = editOf(pin);
            return message ? kind.withMessage(pin, message) : pin;
          })
        : pins);
    },
  };
}
