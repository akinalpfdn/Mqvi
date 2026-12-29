import type { GroupProfile } from "../../api/groupDM";
import type { GroupHistory, GroupMessage } from "../../api/groupChat";
import type { ChatMessage } from "../../hooks/useChatContext";
import type { ReactionGroup, User } from "../../types";
import { identityToUser } from "../../utils/identityUser";
import { authorDisplayName } from "../../utils/deletedUser";
import type { TFunction } from "i18next";

export function groupUser(user_id: string, profile: GroupProfile): User {
  const user = identityToUser({ user_id, ...profile });
  return { ...user, status: "offline", deleted_at: profile.deleted_at };
}

function groupEvent(m: GroupMessage, t: TFunction<"dm">) {
  const key = m.kind === "joined" ? "groupJoined" : m.kind === "left" ? "groupLeft" : "groupRemoved";
  return t(key, { name: authorDisplayName(m.author) || t("common:deletedUser") });
}

export function chatRows(history: GroupHistory, me: string, t: TFunction<"dm">): ChatMessage[] {
  return history.messages.map((m) => {
    const reactions = new Map<string, ReactionGroup>();
    for (const r of m.reactions) {
      const item: ReactionGroup = reactions.get(r.emoji) ?? { emoji: r.emoji, count: 0, users: [] };
      item.users.push(r.user_id);
      item.count++;
      reactions.set(r.emoji, item);
    }
    const recipients = history.receipts.filter((r) => r.user_id !== me && r.start_seq < m.seq);
    const own = m.user_id === me && recipients.length > 0;
    const q = m.reply;
    return {
      id: m.id, user_id: m.user_id, author: groupUser(m.user_id, m.author), groupMembership: history.membership_id,
      created_at: m.created_at, edited_at: m.edited_at ?? null, is_pinned: m.pinned,
      message_type: m.kind === "message" ? "text" : "group-event",
      content: m.kind === "message" ? m.content : groupEvent(m, t),
      sticker: m.sticker,
      attachments: m.attachments.map((a, index) => ({ ...a, id: m.id + "-" + index })),
      reactions: Array.from(reactions.values()),
      reply_to_id: q?.id ?? null, referenced_message: q ? {
        id: q.id, author: q.deleted ? null : groupUser(q.user_id, q.author), content: q.deleted ? null : q.content,
        sticker: !q.deleted && q.sticker,
      } : null,
      delivered: own && recipients.every((r) => r.delivered_seq >= m.seq),
      read: own && recipients.every((r) => r.read_seq >= m.seq),
    };
  });
}
