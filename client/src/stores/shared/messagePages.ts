import type { DMMessage, Message, ReactionGroup } from "../../types";
import { snapshots } from "./snapshots";
import { deleteMessageFromRecord, updateMessageInRecord, updateReactionInRecord } from "./messageUtils";

function messagePages<T extends Message | DMMessage>() {
  const reads = snapshots<T[]>();
  return {
    begin: reads.begin,
    create(channel: string, message: T) {
      reads.record(channel, (page) => page.some((item) => item.id === message.id)
        ? page : [...page, message]);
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
