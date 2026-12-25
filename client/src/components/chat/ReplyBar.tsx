/** ReplyBar — Reply preview bar shown above input. */

import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useChatContext, type ChatMessage } from "../../hooks/useChatContext";
import { useRolesForServer } from "../../stores/roleStore";
import { authorDisplayName } from "../../utils/deletedUser";
import { mentionsToText } from "../../utils/mentions";

type ReplyBarProps = {
  message: ChatMessage;
  onCancel: () => void;
};

function ReplyBar({ message, onCancel }: ReplyBarProps) {
  const { t } = useTranslation("chat");
  const { members, serverId } = useChatContext();
  const roles = useRolesForServer(serverId);

  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = bar.current;
    if (!target?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Scope to this column: split panes can display the same conversation.
    const area = target.closest(".chat-area");
    const source = area?.querySelector(`#msg-${CSS.escape(message.id)} .msg-body`)?.getBoundingClientRect();
    const dest = target.getBoundingClientRect();
    const visible = source && source.bottom > (area?.getBoundingClientRect().top ?? 0) && source.top < dest.top;
    const x = visible ? source.left + source.width / 2 - dest.left - dest.width / 2 : 0;
    const y = visible ? source.top - dest.top + source.height / 2 : -56;
    const animation = target.animate([
      { transform: `translate(${x}px, ${Math.min(-12, y)}px) scale(.7)`, opacity: 0 },
      { transform: "none", opacity: 1 },
    ], { duration: 310, easing: "cubic-bezier(.19,.8,.28,1)" });
    return () => animation?.cancel();
  }, [message.id]);

  const authorName = authorDisplayName(message.author, t("unknownUser"));

  /** Content preview — shows "noContent" for file-only messages */
  const previewText = message.content == null ? t("noContent") : mentionsToText(message.content, members, roles);

  return (
    <div ref={bar} className="reply-bar">
      {/* Reply arrow icon */}
      <svg
        className="reply-bar-icon"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" />
      </svg>

      <span className="reply-bar-user">
        {t("replyingTo", { user: authorName })}
      </span>

      <span className="reply-bar-text">{previewText}</span>

      {/* Cancel button */}
      <button className="reply-bar-close" onClick={onCancel} title="Escape">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
        </svg>
      </button>
    </div>
  );
}

export default ReplyBar;
