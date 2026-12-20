import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { JoinedGroup } from "../../api/groupDM";
import { startGroupCall, useGroupCalls, watchGroupCall } from "../../stores/groupCalls";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useUIStore } from "../../stores/uiStore";
import DMCallButtons from "../dm/DMCallButtons";
import PanelHeaderActions from "../layout/PanelHeaderActions";

export default function GroupCallActions({ entry }: { entry: JoinedGroup }) {
  const { t } = useTranslation("dm");
  const supported = useGroupCalls((s) => s.supported);
  const room = useGroupCalls((s) => s.rooms[entry.id]);
  const pending = useGroupCalls((s) => s.pending);
  const current = useP2PCallStore((s) => s.activeCall);
  useEffect(() => supported ? watchGroupCall(entry.id) : undefined, [entry.id, entry.membership_id, supported]);
  if (!supported) return null;
  const id = room?.membership_id === entry.membership_id ? room.call_id : undefined;
  if (!id) return <PanelHeaderActions>
    <DMCallButtons iconSize={18} disabled={pending || !!current || !room}
      startGroup={(type) => startGroupCall(entry, type)} />
  </PanelHeaderActions>;
  const here = current?.id === id && !!current.end_key;
  return <div className="group-call-strip">
    <span>{t("groupCallParticipants", { count: room?.participants?.length ?? 0 })}</span>
    <button className="group-primary" type="button" disabled={pending || (!!current && !here)}
      onClick={() => here ? useUIStore.getState().openTab(id, "p2p", entry.name) : startGroupCall(entry, "voice", id)}>
      {t(here ? "returnGroupCall" : "joinGroupCall")}
    </button>
  </div>;
}
