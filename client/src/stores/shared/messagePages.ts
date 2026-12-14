import type { DMMessage, Message, ReactionGroup } from "../../types";
import { keepClientNonce, mergeLatestPage } from "../../utils/messageSync";
import { snapshots } from "./snapshots";
import { deleteMessageFromRecord, updateMessageInRecord, updateReactionInRecord } from "./messageUtils";

function messagePages<T extends Message | DMMessage>() {
  const reads = snapshots<T[]>();
  return {
    begin: reads.begin,
    cancel: reads.cancel,
    latest(read: ReturnType<typeof reads.begin>, held: T[], page: T[], complete: boolean) {
      const merged = mergeLatestPage(held, page, complete);
      const messages = read.apply(merged.messages);
      const ids = new Set(page.map((m) => m.id));
      return { messages, replaced: merged.replaced, confirmed: messages.filter((m) => ids.has(m.id)) };
    },
    create(channel: string, message: T) {
      reads.record(channel, (page) => {
        const index = page.findIndex((item) => item.id === message.id);
        if (index < 0) return [...page, message];
        const copy = keepClientNonce(message, page[index]);
        if (copy === page[index]) return page;
        const next = [...page];
        next[index] = copy;
        return next;
      }, undefined, "");
    },
    edit(channel: string, message: T) {
      reads.record(channel, (page) => updateMessageInRecord({ page }, "page", message).page, message.id);
    },
    remove(channel: string, id: string) {
      reads.record(channel, (page) => deleteMessageFromRecord({ page }, "page", id).page, id);
    },
    react(channel: string, id: string, reactions: ReactionGroup[]) {
      reads.record(channel, (page) => updateReactionInRecord({ page }, "page", id, reactions).page);
    },
  };
}

export const channelPages = messagePages<Message>();
export const dmPages = messagePages<DMMessage>();
