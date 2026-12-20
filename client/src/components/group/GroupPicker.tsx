import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GroupDM, JoinedGroup } from "../../api/groupDM";
import { useBlockStore } from "../../stores/blockStore";
import { useFriendStore } from "../../stores/friendStore";
import { changeGroup } from "../../stores/groupActions";
import { randomId } from "../../utils/randomId";
import { searchKey } from "../../utils/mobileSearch";
import Avatar from "../shared/Avatar";
import GroupIcon from "./GroupIcon";

type Props = { close: () => void; existing?: { group: GroupDM; entry: JoinedGroup } };

export default function GroupPicker({ close, existing }: Props) {
  const { t } = useTranslation("dm");
  const friends = useFriendStore((s) => s.friends);
  const loading = useFriendStore((s) => s.isLoading);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ input: string; nonce: string } | null>(null);
  const capacity = 32 - (existing?.group.members.length ?? 1);
  const eligible = friends.filter((f) => !blocked.includes(f.user_id) &&
    !existing?.group.members.some((m) => m.user_id === f.user_id));
  const matches = eligible.filter((f) => searchKey([f.display_name, f.username].join(" ")).includes(searchKey(query)));
  const valid = ids.length <= capacity && ids.every((id) => eligible.some((f) => f.user_id === id))
    && (existing ? ids.length > 0 : ids.length >= 2 && !!name.trim());

  async function submit() {
    if (busy || !valid) return;
    setBusy(true);
    const input = JSON.stringify([name.trim(), ids]);
    if (attempt.current?.input !== input) attempt.current = { input, nonce: randomId() };
    try {
      const ok = await changeGroup(existing ? { kind: "add", entry: existing.entry, friends: ids }
        : { kind: "create", name: name.trim(), friends: ids, nonce: attempt.current.nonce });
      if (ok) close();
    } finally { setBusy(false); }
  }

  return <form className="group-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
    {!existing && <label className="group-title-field">
      <span className="group-avatar"><GroupIcon /></span>
      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} disabled={busy}
        aria-label={t("groupName")} placeholder={t("groupName")} />
    </label>}
    <div className="group-split"><strong>{t(existing ? "groupAdd" : "groupChoose")}</strong>
      <span>{ids.length} / {capacity}</span></div>
    <input type="search" placeholder={t("groupFind")} aria-label={t("groupFind")} value={query}
      onChange={(e) => setQuery(e.target.value)} />
    <div className="group-people">
      {matches.map((f) => {
        const checked = ids.includes(f.user_id);
        const label = f.display_name || f.username;
        return <label key={f.user_id} className="group-person">
          <Avatar name={label} avatarUrl={f.avatar_url} size={38} />
          <span><strong dir="auto">{label}</strong><small>@{f.username}</small></span>
          <input type="checkbox" checked={checked} disabled={busy || (!checked && ids.length >= capacity)}
            onChange={() => setIds((prev) => checked ? prev.filter((id) => id !== f.user_id) : [...prev, f.user_id])} />
        </label>;
      })}
      {!matches.length && <p>{loading ? t("common:loading") : !eligible.length ? t("groupNoFriends") : t("common:noResults")}</p>}
    </div>
    <p className="group-note">{t("groupNotice")}</p>
    <button className="group-primary" disabled={busy || !valid}>{busy ? t("common:loading") : t(existing ? "groupAdd" : "groupCreate")}</button>
  </form>;
}
