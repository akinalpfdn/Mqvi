import { UPLOAD_ABORTED } from "../../api/client";
import type { APIResponse, DMMessage, Message, ReactionGroup } from "../../types";
import { keepClientNonce, mergeLatestPage } from "../../utils/messageSync";
import { snapshots } from "./snapshots";
import { deleteMessageFromRecord, updateMessageInRecord, updateReactionInRecord } from "./messageUtils";

export type OlderPageResult = "loaded" | "skipped" | "failed";

// A cancelled request or a retired conversation must not invite the reader to retry.
export function olderPageFailure(response: APIResponse, sameCursor: boolean, retire: () => void): OlderPageResult {
  // Access applies to the whole conversation even if its oldest message changed.
  if (response.httpStatus === 403 || response.httpStatus === 404) {
    retire();
    return "skipped";
  }
  return sameCursor && response.code !== UPLOAD_ABORTED ? "failed" : "skipped";
}

function messagePages<T extends Message | DMMessage>() {
  const reads = snapshots<T[]>();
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
      receives.record(channel, undefined, id);
      reads.record(channel, (page) => deleteMessageFromRecord({ page }, "page", id).page, id);
    },
    react(channel: string, id: string, reactions: ReactionGroup[]) {
      reads.record(channel, (page) => updateReactionInRecord({ page }, "page", id, reactions).page);
    },
  };
}

export const channelPages = messagePages<Message>();
export const dmPages = messagePages<DMMessage>();
