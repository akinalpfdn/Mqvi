import { useTranslation } from "react-i18next";
import { useBlockStore } from "../../stores/blockStore";
import { mentionsToText } from "../../utils/mentions";
import type { ChatMessage } from "../../hooks/useChatContext";
import type { MemberWithRoles, Role } from "../../types";

type Props = {
  message: ChatMessage;
  members: MemberWithRoles[];
  roles: Role[];
  onJump: () => void;
};

export default function MessageReplyPreview({ message, members, roles, onJump }: Props) {
  const { t } = useTranslation("chat");
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);
  const isReplyToBlocked =
    !!message.referenced_message?.author && blockedUserIds.includes(message.referenced_message.author.id);

  return (
    <div className="msg-reply-preview" onClick={onJump}
      role="button" tabIndex={0} onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onJump(); }
      }}>
      <div className="msg-reply-bar" />
      {message.referenced_message?.author ? (
        isReplyToBlocked ? (
          <span className="msg-reply-deleted">{t("blockedMessageReply")}</span>
        ) : (
          <>
            <span className="msg-reply-author">
              {message.referenced_message.author.deleted_at
                ? t("deletedUser", { ns: "common" })
                : (message.referenced_message.author.display_name ??
                  message.referenced_message.author.username)}
            </span>
            <span className="msg-reply-content">
              {message.referenced_message.content
                ? mentionsToText(message.referenced_message.content, members, roles)
                : t("noContent")}
            </span>
          </>
        )
      ) : (
        <span className="msg-reply-deleted">{t("replyDeleted")}</span>
      )}
    </div>
  );
}
