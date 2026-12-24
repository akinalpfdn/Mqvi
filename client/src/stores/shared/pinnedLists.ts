/** The pinned messages of each conversation: what a channel's list and a DM's have in common. */
import { isTransientStatus, UPLOAD_ABORTED } from "../../api/client";
import type { APIResponse, ChangePosition } from "../../types";
import { recoveryRetry } from "../../utils/recoveryRetry";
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
  owner: () => string | undefined;
  /** Whether a failed read is worth another try now. */
  isOnScreen: (channelId: string) => boolean;
};

/** A list that was asked for and has not come yet. */
type Owed<P> = {
  ask: () => Promise<APIResponse<P[]>>;
  owner: string | undefined;
  asking: boolean;
  retry: ReturnType<typeof recoveryRetry>;
};

export function pinnedLists<P, M extends PinnedMessageCopy>(
  kind: PinKind<P, M>, set: (patch: (state: Lists<P>) => Lists<P>) => void,
) {
  /** Pins that change while the list is being read go on top of the answer. */
  const reads = snapshots<P[]>();
  const owed = new Map<string, Owed<P>>();

  function change(channelId: string, apply: (pins: P[]) => P[]) {
    reads.record(channelId, apply);
    set((state) => {
      const held = state.pins[channelId] ?? [];
      const next = apply(held);
      return next === held ? state : { pins: { ...state.pins, [channelId]: next } };
    });
  }

  function isDue(channelId: string, debt: Owed<P>) {
    if (debt.owner !== kind.owner()) owed.delete(channelId);
    return owed.get(channelId) === debt && kind.isOnScreen(channelId);
  }

  function demand(channelId: string, ask: Owed<P>["ask"]): Promise<void> {
    owed.get(channelId)?.retry.cancel();
    const debt: Owed<P> = { ask, owner: kind.owner(), asking: false, retry: recoveryRetry() };
    owed.set(channelId, debt);
    return attempt(channelId, debt);
  }

  async function attempt(channelId: string, debt: Owed<P>): Promise<void> {
    const read = reads.begin(channelId);
    debt.asking = true;
    try {
      const res = await debt.ask();
      const isNewest = owed.get(channelId) === debt;
      if (res.success && res.data) {
        if (!read.pending()) return;
        if (isNewest) owed.delete(channelId);
        const pins = read.apply(res.data);
        set((state) => ({ pins: { ...state.pins, [channelId]: pins } }));
      } else if (isNewest) {
        if (res.code === UPLOAD_ABORTED || !isTransientStatus(res.httpStatus)) owed.delete(channelId);
        else debt.retry.schedule(() => {
          if (isDue(channelId, debt)) void attempt(channelId, debt);
        });
      }
    } finally {
      debt.asking = false;
      read.close();
    }
  }

  /** An event can come after an answer that already holds a later edit. */
  const isOlder = (message: M, held: M | undefined) =>
    held?.change_seq !== undefined && message.change_seq !== undefined && message.change_seq < held.change_seq;

  return {
    /** Asks the server. A read that fails is tried again while the conversation is on screen. */
    read: (channelId: string, ask: () => Promise<APIResponse<P[]>>) => demand(channelId, ask),
    /** The conversation was just read successfully, so a list that failed can be asked for again. */
    async readOwed(channelId: string): Promise<void> {
      const debt = owed.get(channelId);
      if (debt && !debt.asking && isDue(channelId, debt)) await demand(channelId, debt.ask);
    },
    isOwed: (channelId: string) => owed.has(channelId),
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
