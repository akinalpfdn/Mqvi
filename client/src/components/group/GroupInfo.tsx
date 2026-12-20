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
import "./groupInfo.css";

type Props = { entry: JoinedGroup; group: GroupDM; me: string; openMessages: (view: "pins" | "search") => void; close: () => void };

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
    <div className="group-info">
      <div className="group-info-profile">
        <div className="group-avatar">
          <GroupIcon />
          {manage && <button className="group-info-edit" aria-label={t("groupEdit")} title={t("groupEdit")} onClick={() => setView("edit")}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5ZM14 6l4 4" /></svg>
          </button>}
        </div>
        <h3 dir="auto">{group.name}</h3>
        {group.description && <p dir="auto">{group.description}</p>}
      </div>
      <div className="group-info-actions">
        <button aria-label={t("searchInMessages")} onClick={() => openMessages("search")}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></svg>
          {t("common:search")}
        </button>
        <button disabled={busy} aria-label={t(entry.muted ? "unmuteDM" : "muteDM")} onClick={() => void run({ kind: "mute", entry })}>
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M10 20a2.5 2.5 0 0 0 4 0" />
            {entry.muted ? <path d="M3 3l18 18M6 6.5A7 7 0 0 0 5.5 9c0 5-2 5.5-2 8h13.3M9 3.6A6.5 6.5 0 0 1 18.5 9c0 2 .3 3.5 1 4.5" />
              : <path d="M5.5 9a6.5 6.5 0 0 1 13 0c0 5 2 5.5 2 8h-17c0-2.5 2-3 2-8Z" />}
          </svg>
          {t(entry.muted ? "groupUnmute" : "groupMute")}
        </button>
        <button aria-label={t("chat:pinnedMessages")} onClick={() => openMessages("pins")}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 3l6 6-3 1-4 5v4l-9-9h4l5-4zM9 15l-6 6" /></svg>
          {t("groupPins")}
        </button>
      </div>
      <div className="group-info-heading">
        <h4>{t("groupMembers")} <span>{group.members.length}</span></h4>
        {manage && group.members.length < 32 && <button onClick={() => setView("add")}>
          <GroupIcon add />{t("groupAdd")}
        </button>}
      </div>
      <ul className="group-roster">
        {group.members.map((m) => {
          const user = groupUser(m.user_id, m);
          const label = authorDisplayName(user);
          const isOwner = group.owner_id === user.id;
          const canChange = manage && user.id !== me && !isOwner && (owner || !m.is_admin);
          const show = selected === m.id;
          return <li key={m.id}>
            <div className="group-person">
              <FriendAvatar user={user} label={label} size={44} showStatus />
              <span><strong dir="auto">{label}</strong>{!m.deleted_at && <small>@{m.username}</small>}</span>
              {(isOwner || m.is_admin) && <small className="group-role">{t(isOwner ? "groupOwner" : "groupAdmin")}</small>}
              {canChange && <button className="group-more" aria-label={t("moreActions") + " · " + label}
                aria-expanded={show} onClick={() => setSelected(show ? "" : m.id)}>
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h.1M12 12h.1M19 12h.1" strokeWidth="3.5" /></svg>
              </button>}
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
          </li>;
        })}
      </ul>
      <p className="group-note">{t("groupHistoryNotice")}</p>
      {owner && group.members.length > 1 ? <p className="group-note">{t("groupTransferFirst")}</p> :
      <button className="group-action group-danger" disabled={busy}
        onClick={() => void run({ kind: "leave", entry }, t(owner ? "groupCloseConfirm" : "groupLeaveConfirm"))}>{leave}</button>}
    </div>
  </GroupDialog>;
}
