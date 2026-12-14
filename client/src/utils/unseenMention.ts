import type { ChatMessage } from "../hooks/useChatContext";
import type { MentionWatermark } from "../stores/readStateStore";

export function isUnseenMention(
  message: Pick<ChatMessage, "id" | "user_id" | "created_at" | "mentions" | "role_mentions">,
  userId: string,
  roles: ReadonlySet<string> | null,
  blocked: readonly string[],
  seen?: MentionWatermark,
) {
  if (blocked.includes(message.user_id)) return false;
  if (seen && (message.created_at < seen.at ||
      (message.created_at === seen.at && message.id <= seen.messageId))) return false;
  return message.mentions?.includes(userId) || !!message.role_mentions?.some((id) => roles?.has(id));
}
