import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { DirectCallContext } from "../directCall";
import { useAuthStore } from "../../../stores/authStore";
import { useDMStore } from "../../../stores/dmStore";
import { useUIStore } from "../../../stores/uiStore";
import { useGroupDMStore } from "../../../stores/groupDMStore";
import ChatControl from "./ChatControl";

export function DirectChatControl() {
  const call = useContext(DirectCallContext);
  const { t } = useTranslation("common");
  const me = useAuthStore((s) => s.user?.id);
  const peerId = call?.caller_id === me ? call?.receiver_id : call?.caller_id;
  const dm = useDMStore((s) => s.channels.find((ch) => ch.other_user.id === peerId));
  const group = call?.group;
  if (group) return <ChatControl variant="room" isOpen={false} label={t("openChat")}
    onToggle={() => useGroupDMStore.getState().select(group)} />;
  if (!dm) return null;
  return <ChatControl variant="room" isOpen={false} label={t("openChat")}
    onToggle={() => useUIStore.getState().openTab(dm.id, "dm", dm.other_user.display_name ?? dm.other_user.username)} />;
}
