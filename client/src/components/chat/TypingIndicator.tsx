/** TypingIndicator — "X is typing..." display. Works in both channel and DM via ChatContext. */

import { useTranslation } from "react-i18next";
import { useTypingUsers } from "../../hooks/useChatContext";
import { useBlockStore } from "../../stores/blockStore";

function TypingIndicator() {
  const { t } = useTranslation("chat");
  // Its own context, not ChatContext: this is the only component that wants a value that changes
  // on every keystroke, and it must not drag the message list along with it.
  const allTyping = useTypingUsers();
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);
  const typingUsers = allTyping.filter((user) => !blockedUserIds.includes(user.id));

  if (typingUsers.length === 0) return null;

  const text =
    typingUsers.length === 1
      ? t("typing", { user: typingUsers[0].name })
      : t("typingMultiple", { count: typingUsers.length });

  return (
    <div className="typing-indicator">
      <div className="typing-dots">
        <i />
        <i />
        <i />
      </div>
      <span>{text}</span>
    </div>
  );
}

export default TypingIndicator;
