import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { GroupDM, JoinedGroup } from "../../api/groupDM";
import { useConfirm } from "../../hooks/useConfirm";
import { changeGroup } from "../../stores/groupActions";
import { authorDisplayName } from "../../utils/deletedUser";
import FriendAvatar from "../shared/FriendAvatar";
import GroupPicker from "./GroupPicker";
import GroupDialog from "./GroupDialog";
import GroupIcon from "./GroupIcon";
import { groupUser } from "./groupMessages";

type Props = { entry: JoinedGroup; group: GroupDM; me: string; openMessages?: (view: "pins" | "search") => void; close: () => void };

export default function GroupInfo({ entry, group, me, openMessages, close }: Props) {
  const { t } = useTranslation("dm");
  const [view, setView] = useState<"info" | "edit" | "add">("info");
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const confirm = useConfirm();
  const owner = group.owner_id === me;
  const manage = owner || group.members.some((m) => m.id === entry.membership_id && m.is_admin);
  const leave = owner ? t("groupClose") : t("groupLeave");

  async function run(change: Parameters<typeof changeGroup>[0], message?: string) {
    if (busy || (message && !await confirm({ message, danger: true }))) return;
    setBusy(true);
    try {
      if (await changeGroup(change) && change.kind !== "mute") close();
    } finally { setBusy(false); }
  }

  const back = () => setView("info");
  if (view === "add") return <GroupDialog title={t("groupAdd")} close={back}>
    <GroupPicker existing={{ entry, group }} close={close} />
  </GroupDialog>;
  if (view === "edit") return <GroupDialog title={t("groupEdit")} close={back}>
    <form className="group-form" onSubmit={(e) => { e.preventDefault(); void run({ kind: "info", entry, name, description }); }}>
      <label>{t("groupName")}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
      <label>{t("groupAbout")}<textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={1000} /></label>
      <button className="group-primary" disabled={!name.trim() || busy}>{t("common:save")}</button>
    </form>
  </GroupDialog>;

  return <GroupDialog title={t("groupInfo")} close={close}>
    <div className="group-title-field">
      <span className="group-avatar"><GroupIcon /></span>
      <strong dir="auto">{group.name}</strong>
      {manage && <button className="group-action" onClick={() => setView("edit")}>{t("groupEdit")}</button>}
    </div>
    {openMessages && <div className="group-split">
      <button className="group-action" onClick={() => openMessages("pins")}>{t("chat:pinnedMessages")}</button>
      <button className="group-action" onClick={() => openMessages("search")}>{t("searchInMessages")}</button>
    </div>}
    {group.description && <p className="group-about" dir="auto">{group.description}</p>}
    <div className="group-split">
      <button className="group-action" disabled={busy} onClick={() => void run({ kind: "mute", entry })}>
        {t(entry.muted ? "unmuteDM" : "muteDM")}
      </button>
      {manage && group.members.length < 32 && <button className="group-action" onClick={() => setView("add")}>
        <GroupIcon add />{t("groupAdd")}
      </button>}
    </div>
    <p className="group-note">{t("groupNotice")}</p>
    <strong>{t("groupMembers")} · {group.members.length} / 32</strong>
    <div className="group-people">
      {group.members.map((m) => {
        const user = groupUser(m.user_id, m);
        const label = authorDisplayName(user);
        const isOwner = group.owner_id === user.id;
        const canChange = manage && user.id !== me && !isOwner && (owner || !m.is_admin);
        const show = selected === m.id;
        return <div key={m.id}>
          <div className="group-person">
            <FriendAvatar user={user} label={label} size={38} showStatus />
            <span><strong dir="auto">{label}</strong>{!m.deleted_at && <small>@{m.username}</small>}</span>
            {(isOwner || m.is_admin) && <small className="group-role">{t(isOwner ? "groupOwner" : "groupAdmin")}</small>}
            {canChange && <button className="group-more" aria-label={t("moreActions") + " · " + label}
              aria-expanded={show} onClick={() => setSelected(show ? "" : m.id)}>•••</button>}
          </div>
          {show && canChange && <div className="group-options">
            {owner && !m.deleted_at && <>
              <button disabled={busy} onClick={() => void run({ kind: "admin", entry, user: user.id, enabled: !m.is_admin })}>
                {t(m.is_admin ? "groupDemote" : "groupPromote")}
              </button>
              <button disabled={busy} onClick={() => void run({ kind: "transfer", entry, user: user.id }, t("groupTransferConfirm", { name: label }))}>
                {t("groupTransfer")}
              </button>
            </>}
            <button className="group-danger" disabled={busy} onClick={() => void run({ kind: "remove", entry, user: user.id }, t("groupRemoveConfirm", { name: label }))}>
              {t("groupRemove")}
            </button>
          </div>}
        </div>;
      })}
    </div>
    {owner && group.members.length > 1 ? <small>{t("groupTransferFirst")}</small> :
      <button className="group-action group-danger" disabled={busy}
        onClick={() => void run({ kind: "leave", entry }, t(owner ? "groupCloseConfirm" : "groupLeaveConfirm"))}>{leave}</button>}
  </GroupDialog>;
}
