import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useActiveMembers } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { isUnseenMention } from "../../utils/unseenMention";

export function ChannelUnread({ count }: { count: number }) {
  const { t } = useTranslation("servers");
  return count > 0 ? (
    <span className="ch-tree-badge" aria-label={t("unreadMessages", { count })}>{count > 99 ? "99+" : count}</span>
  ) : null;
}

// The directory has no mention totals. Only mark mentions already available on this device.
function Mention({ id }: { id: string }) {
  const { t } = useTranslation("channels");
  const me = useAuthStore((s) => s.user?.id);
  const roles = useActiveMembers().find((m) => m.id === me)?.roles;
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const seen = useReadStateStore((s) => s.lastMentionSeen[id]);
  const messages = useMessageStore((s) => s.messagesByChannel[id] ?? s.arrivedByChannel[id]);
  const mentioned = useMemo(() => {
    if (!me || !messages?.length) return false;
    const ids = roles?.length ? new Set(roles.map((r) => r.id)) : null;
    return messages.some((m) => isUnseenMention(m, me, ids, blocked, seen));
  }, [messages, me, roles, blocked, seen]);
  return mentioned ? <span role="img" className="phone-mention" aria-label={t("unseenMention")}>@</span> : null;
}

export function PhoneChannelStatus({ id, muted, count }: { id: string; muted: boolean; count: number }) {
  const { t } = useTranslation("dm");
  if (muted) return (
    <svg className="inbox-status" role="img" aria-label={t("muted")} viewBox="0 0 24 24">
      <path d="M3 3l18 18M6 6v9l-2 2h13M9 4a6 6 0 0 1 9 5v5M10 20q2 2 4 0" />
    </svg>
  );
  return <><Mention id={id} /><ChannelUnread count={count} /></>;
}
