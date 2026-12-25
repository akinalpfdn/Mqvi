import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { groupHistory, type GroupMessage, type GroupTarget } from "../../api/groupChat";
import { useChatContext } from "../../hooks/useChatContext";
import { useBlockStore } from "../../stores/blockStore";
import { authorDisplayName } from "../../utils/deletedUser";
import { mentionsToText } from "../../utils/mentions";
import FriendAvatar from "../shared/FriendAvatar";
import GroupDialog from "./GroupDialog";
import { groupUser } from "./groupMessages";

export default function GroupSearch({ entry, initial, pins, close, jump }: {
  entry: GroupTarget; initial: string; pins: boolean; close: () => void; jump: (id: string) => void;
}) {
  const { t } = useTranslation("dm");
  const { members } = useChatContext();
  const [query, setQuery] = useState(initial);
  const [before, setBefore] = useState<number>();
  const [rows, setRows] = useState<GroupMessage[]>([]);
  const [status, setStatus] = useState<"busy" | "done" | "more" | "error">("busy");
  const [attempt, setAttempt] = useState(0);
  const known = useBlockStore((s) => s.hasLoaded);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const { id, membership_id } = entry;
  const q = query.trim();
  const short = !pins && Array.from(q).length < 3;
  useEffect(() => {
    if (short) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const res = await groupHistory(id, { q, pinned: pins, before }, controller.signal);
      if (controller.signal.aborted) return;
      if (!res.success || !res.data || res.data.membership_id !== membership_id) return setStatus("error");
      const next = res.data.messages.slice().reverse();
      setRows((held) => before ? [...held, ...next] : next);
      setStatus(res.data.more ? "more" : "done");
    }, pins || before ? 0 : 280);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, membership_id, q, pins, before, short, attempt]);

  return <GroupDialog title={t(pins ? "pinned" : "searchInMessages")} close={close}>
    {!pins && <input type="search" autoFocus aria-label={t("common:search")} value={query} placeholder={t("groupMinSearch")}
      onChange={(e) => {
        setQuery(e.target.value);
        if (q !== e.target.value.trim()) { setStatus("busy"); setBefore(undefined); setRows([]); }
      }} />}
    {rows.map((m) => {
      const label = authorDisplayName(m.author);
      return <div key={m.id} className="group-person">
        <FriendAvatar user={groupUser(m.user_id, m.author)} label={label} size={36} showStatus />
        <button className="group-result" onClick={() => { jump(m.id); close(); }}>
          <strong dir="auto">{label}</strong>
          <small dir="auto">{!known || blocked.includes(m.user_id) ? t("chat:blockedMessageReply") : mentionsToText(m.content, members, []) || t("previewFile")}</small>
        </button>
      </div>;
    })}
    {!short && (status === "busy" ? <p>{t("common:loading")}</p> : status === "error" ?
      <button className="group-action" onClick={() => setAttempt(attempt + 1)}>{t("groupRetry")}</button> :
      status === "more" ? <button className="group-action" onClick={() => { setStatus("busy"); setBefore(rows.at(-1)?.seq); }}>{t("groupMore")}</button>
      : !rows.length && <p>{t("common:noResults")}</p>)}
  </GroupDialog>;
}
