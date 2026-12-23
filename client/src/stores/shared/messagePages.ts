import type { DMMessage, Message } from "../../types";
import { snapshots } from "./snapshots";

/** Tells a read, a send or a receive still under way which messages were edited or deleted meanwhile. */
function messagePages<T extends Message | DMMessage>() {
  const reads = snapshots<never>();
  // Socket edits run in receive order, even if the dispatcher times out.
  // An earlier edit invalidates a page, never a later queued edit.
  const receives = snapshots<never>();
  return {
    begin: reads.begin,
    beginReceive: receives.begin,
    cancel(channel: string) {
      reads.cancel(channel);
      receives.cancel(channel);
    },
    /** The session ended: nothing still being read or received belongs to the next one. */
    cancelAll() {
      reads.cancelAll();
      receives.cancelAll();
    },
    edit(channel: string, message: T) {
      reads.record(channel, undefined, message.id);
    },
    remove(channel: string, id: string) {
      receives.record(channel, undefined, id);
      reads.record(channel, undefined, id);
    },
  };
}

export const channelPages = messagePages<Message>();
export const dmPages = messagePages<DMMessage>();
