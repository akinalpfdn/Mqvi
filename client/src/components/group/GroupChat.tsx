import { useTranslation } from "react-i18next";
import { groupTab, joined, useGroupDMStore } from "../../stores/groupDMStore";
import { useAuthStore } from "../../stores/authStore";
import LoadingIndicator from "../shared/LoadingIndicator";
import GroupChatProvider from "./GroupChatProvider";

export default function GroupChat({ tabId }: { tabId: string }) {
  const { t } = useTranslation("dm");
  const me = useAuthStore((s) => s.user?.id);
  const entry = useGroupDMStore((s) => s.entries.find((e) => joined(e) && groupTab(e) === tabId));
  const failed = useGroupDMStore((s) => s.failed);
  if (!entry || !joined(entry) || !me) return <div className="no-channel">
    {failed ? <button className="group-action" onClick={() => useGroupDMStore.getState().invalidate()}>{t("groupRetry")}</button>
      : <LoadingIndicator />}
  </div>;
  return <GroupChatProvider key={tabId + me} entry={entry} me={me} />;
}
