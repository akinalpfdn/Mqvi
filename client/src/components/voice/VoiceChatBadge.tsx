import { useTranslation } from "react-i18next";

export default function VoiceChatBadge({ count }: { count: number }) {
  const { t } = useTranslation("voice");
  if (!count) return null;
  return (
    <span key={count} className="ch-tree-badge voice-chat-badge" role="img"
      aria-label={t("chatUnread", { count })}>
      {count > 99 ? "99+" : count}
    </span>
  );
}
