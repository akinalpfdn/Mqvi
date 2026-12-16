import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { DirectCallContext } from "../directCall";
import { useP2PCallStore } from "../../../stores/p2pCallStore";
import { useAuthStore } from "../../../stores/authStore";
import { useDMStore } from "../../../stores/dmStore";
import { useUIStore } from "../../../stores/uiStore";
import ChatControl from "./ChatControl";
import MediaToggleIcon from "./MediaToggleIcon";
import { VOICE_CONTROL_CLASSES, controlClass } from "./voiceControlClasses";

const ROOM = VOICE_CONTROL_CLASSES.room;

export function DirectCameraControl() {
  const { t } = useTranslation("common");
  const on = useP2PCallStore((s) => s.isVideoOn);
  const busy = useP2PCallStore((s) => s._mediaChanging || s.mediaStatus !== "connected");
  return (
    <button type="button" className={controlClass(ROOM.button, ROOM.off, !on)}
      disabled={busy} onClick={() => useP2PCallStore.setState({ isVideoOn: !on })}
      title={t("toggleCamera")} aria-label={t("toggleCamera")} aria-pressed={on}>
      <MediaToggleIcon kind="camera" off={!on} />
    </button>
  );
}

export function DirectChatControl() {
  const call = useContext(DirectCallContext);
  const { t } = useTranslation("common");
  const me = useAuthStore((s) => s.user?.id);
  const peerId = call?.caller_id === me ? call?.receiver_id : call?.caller_id;
  const dm = useDMStore((s) => s.channels.find((ch) => ch.other_user.id === peerId));
  if (!dm) return null;
  return <ChatControl variant="room" isOpen={false} label={t("openChat")}
    onToggle={() => useUIStore.getState().openTab(dm.id, "dm", dm.other_user.display_name ?? dm.other_user.username)} />;
}
