import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { JoinedGroup } from "../../api/groupDM";
import { startGroupCall, useGroupCalls, watchGroupCall } from "../../stores/groupCalls";
import { continueGroupCallHere, useCallMove } from "../../stores/callMove";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useUIStore } from "../../stores/uiStore";
import CallStrip from "../dm/CallStrip";
import DMCallButtons from "../dm/DMCallButtons";
import PanelHeaderActions from "../layout/PanelHeaderActions";

export default function GroupCallActions({ entry }: { entry: JoinedGroup }) {
  const { t } = useTranslation("dm");
  const supported = useGroupCalls((s) => s.supported);
  const room = useGroupCalls((s) => s.rooms[entry.id]);
  const pending = useGroupCalls((s) => s.pending);
  const current = useP2PCallStore((s) => s.activeCall);
  const movable = useCallMove((s) => s.supported);
  const moving = useCallMove((s) => s.pending);
  const me = useAuthStore((s) => s.user?.id);
  useEffect(() => supported ? watchGroupCall(entry.id) : undefined, [entry.id, entry.membership_id, supported]);
  if (!supported) return null;
  const id = room?.membership_id === entry.membership_id ? room.call_id : undefined;
  if (!id) return <PanelHeaderActions>
    <DMCallButtons iconSize={18} disabled={pending || !!current || !room}
      startGroup={(type) => startGroupCall(entry, type)} />
  </PanelHeaderActions>;
  const here = current?.id === id && !!current.end_key;
  // In the call already, from another device: that place is moved here, a second one is refused.
  const elsewhere = movable && !here && !!me && !!room?.participants?.includes(me);
  function open(callId: string) {
    if (here) useUIStore.getState().openTab(callId, "p2p", entry.name);
    else if (elsewhere) void continueGroupCallHere(entry, callId);
    else startGroupCall(entry, "voice", callId);
  }
  return <CallStrip title={t("groupCallParticipants", { count: room?.participants?.length ?? 0 })}
    detail={t(elsewhere ? "callOnOtherDevice" : "groupCall")}
    action={t(here ? "returnGroupCall" : elsewhere ? "continueCall" : "joinGroupCall")}
    actionHint={elsewhere ? t("continueCallHere") : undefined}
    disabled={pending || moving || (!!current && !here)} onAction={() => open(id)} />;
}
