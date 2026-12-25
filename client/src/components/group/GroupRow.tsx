import { useTranslation } from "react-i18next";
import type { JoinedGroup } from "../../api/groupDM";
import { groupTab, useGroupDMStore } from "../../stores/groupDMStore";
import { draftKey, useMobileStore } from "../../stores/mobileStore";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useUIStore } from "../../stores/uiStore";
import { mentionsToText } from "../../utils/mentions";
import { prepareTabFlight } from "../layout/useTabFlight";
import GroupPhoto from "./GroupPhoto";

export default function GroupRow({ entry, time, tabbed }: { entry: JoinedGroup; time?: string; tabbed?: boolean }) {
  const { t } = useTranslation("dm");
  const open = useGroupDMStore((s) => s.select);
  const id = groupTab(entry);
  const active = useUIStore((s) => s.panels[s.activePanelId]?.tabs.some((tab) =>
    tab.id === s.panels[s.activePanelId].activeTabId && tab.channelId === id));
  const owner = useAuthStore((s) => s.user?.id);
  const draft = useMobileStore((s) => owner && s.drafts[draftKey(owner, "group", id)]?.text.trim());
  const last = entry.last_message;
  const known = useBlockStore((s) => s.hasLoaded);
  const hidden = useBlockStore((s) => last && s.blockedUserIds.includes(last.user_id));
  const unread = entry.unread ?? 0;
  const important = !entry.muted && unread > 0;
  const badge = unread > 0 && <span className="ch-tree-badge">{unread > 99 ? "99+" : unread}</span>;
  const muted = entry.muted && <svg className="inbox-status" viewBox="0 0 24 24" role="img" aria-label={t("muted")}>
    <path d="M3 3l18 18M6 6v9l-2 2h13M9 4a6 6 0 0 1 9 5v5M10 20q2 2 4 0" />
  </svg>;
  if (time === undefined) return (
    <button className={`ch-tree-item ch-tree-dm group-row` + (active ? " active" : "") + (important ? " has-unread" : "") + (entry.muted ? " muted" : "")}
      onClick={(event) => { if (tabbed) prepareTabFlight(event.currentTarget, id); open(entry); }}>
      <GroupPhoto url={entry.avatar_url} />
      <span className="ch-tree-label" dir="auto">{entry.name}</span>
      <span className="ch-tree-dm-indicators">{muted}{badge}</span>
    </button>
  );
  const name = last?.author_name || t("groupMember");
  const preview = !last ? t("noMessages") : !known ? t("previewMessage") : hidden ? t("chat:blockedMessageReply")
    : last.kind === "message" ? [name, mentionsToText(last.content, last.mentions ?? [], []).replace(/\s+/g, " ").trim() || t("previewFile")].join(" · ")
    : last.kind === "joined" ? t("groupJoined", { name }) : last.kind === "left" ? t("groupLeft", { name }) : t("groupRemoved", { name });
  return <button className="inbox-row group-row" data-unread={important} onClick={() => open(entry)}>
    <GroupPhoto url={entry.avatar_url} />
    <span className="inbox-cell">
      <span className="inbox-line"><strong dir="auto">{entry.name}</strong><time>{time}</time></span>
      <span className="inbox-line"><span className="inbox-preview" dir="auto">
        {draft ? <><span className="inbox-draft">{t("draft")} · </span>{draft}</> : preview}
      </span>{muted}{badge}</span>
    </span>
  </button>;
}
