import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { GroupInvite } from "../../api/groupDM";
import { changeGroup } from "../../stores/groupActions";
import { useFriendStore } from "../../stores/friendStore";
import GroupIcon from "./GroupIcon";
import GroupDialog from "./GroupDialog";

export default function GroupInviteRow({ entry, phone }: { entry: GroupInvite; phone?: boolean }) {
  const { t } = useTranslation("dm");
  const from = useFriendStore((s) => s.friends.find((f) => f.user_id === entry.invited_by));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function answer(accept: boolean) {
    setBusy(true);
    try { await changeGroup({ kind: "respond", invitation: entry, accept }); }
    finally { setBusy(false); }
  }
  return <>
    <button className={phone ? "inbox-requests" : "ch-tree-item group-new"} onClick={() => setOpen(true)}>
      <GroupIcon add /><span className="ch-tree-label">{t("groupInvitation", { name: entry.name })}</span>
    </button>
    {open && <GroupDialog title={entry.name} close={() => setOpen(false)}>
      <p>{t("groupReturn", { name: from?.display_name || from?.username || t("groupMember") })}</p>
      <p className="group-note">{t("groupNotice")}</p>
      <div className="group-split">
        <button className="group-action" disabled={busy} onClick={() => void answer(false)}>{t("groupDecline")}</button>
        <button className="group-primary" disabled={busy} onClick={() => void answer(true)}>{t("groupJoin")}</button>
      </div>
    </GroupDialog>}
  </>;
}
