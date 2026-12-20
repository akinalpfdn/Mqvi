import { useTranslation } from "react-i18next";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { identityToUser } from "../../utils/identityUser";
import VoiceRoom from "../voice/VoiceRoom";
import { DirectCallContext } from "../voice/directCall";
import EndCallControl from "../voice/controls/EndCallControl";

export default function P2PCallScreen() {
  const { t } = useTranslation("common");
  const call = useP2PCallStore((s) => s.activeCall);
  const userId = useAuthStore((s) => s.user?.id);

  if (call?.status === "active") {
    return (
      <DirectCallContext.Provider value={{ ...call, layout: call.group ? undefined : "one-to-one" }}>
        <VoiceRoom />
      </DirectCallContext.Provider>
    );
  }
  if (call?.status !== "ringing") {
    return (
      <div className="p2p-call-screen p2p-empty">
        <span className="p2p-status-text">{t("callEnded")}</span>
      </div>
    );
  }

  const outgoing = call.caller_id === userId;
  const peer = outgoing
    ? { user_id: call.receiver_id, username: call.receiver_username, display_name: call.receiver_display_name, avatar_url: call.receiver_avatar }
    : { user_id: call.caller_id, username: call.caller_username, display_name: call.caller_display_name, avatar_url: call.caller_avatar };
  const name = peer.display_name ?? peer.username;
  const cancel = () => {
    const store = useP2PCallStore.getState();
    if (store.activeCall?.id === call.id && store.activeCall.status === "ringing") store.declineCall(call.id);
  };

  return (
    <div className="p2p-call-screen p2p-ringing">
      <div className="p2p-avatar-large">
        {call.group ? <Avatar name={call.group.name} size={120} isCircle /> : <UserAvatarButton user={identityToUser(peer)} label={name}>
          <Avatar name={name} avatarUrl={peer.avatar_url ?? undefined} size={120} isCircle />
        </UserAvatarButton>}
        <div className="p2p-ring-anim" />
      </div>
      <span className="p2p-status-text">
        {t(outgoing ? "callingUser" : "userIsCalling", { username: name })}
      </span>
      <div className="vcb">
        <div className="vcb-inner p2p-controls" role="toolbar" aria-label={t("callControls")}>
          <EndCallControl variant="room" onDisconnect={cancel} />
        </div>
      </div>
    </div>
  );
}
