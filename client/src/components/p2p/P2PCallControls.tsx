/**
 * P2PCallControls — the DM call's row, built from the voice room's controls in their room look so
 * the two rows read the same: mic, deafen (with the output picker), camera, screen share, chat,
 * hang up.
 *
 * What a DM call cannot do is left out rather than shown dead: the soundboard plays into a voice
 * channel's room, the microphone is chosen when the call starts (so no mic picker mid-call), and a
 * screen share has no quality options. `minimal` (ringing) shows hang up alone.
 */

import { useTranslation } from "react-i18next";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { isCapacitor } from "../../utils/constants";
import MicControl from "../voice/controls/MicControl";
import DeafenControl from "../voice/controls/DeafenControl";
import ChatControl from "../voice/controls/ChatControl";
import EndCallControl from "../voice/controls/EndCallControl";
import { VOICE_CONTROL_CLASSES, controlClass } from "../voice/controls/voiceControlClasses";

type P2PCallControlsProps = {
  minimal?: boolean;
};

const ROOM = VOICE_CONTROL_CLASSES.room;

function P2PCallControls({ minimal = false }: P2PCallControlsProps) {
  const { t } = useTranslation("common");
  const activeCall = useP2PCallStore((s) => s.activeCall);
  const isVideoOn = useP2PCallStore((s) => s.isVideoOn);
  const isScreenSharing = useP2PCallStore((s) => s.isScreenSharing);
  const toggleMute = useP2PCallStore((s) => s.toggleMute);
  const toggleDeafen = useP2PCallStore((s) => s.toggleDeafen);
  const toggleVideo = useP2PCallStore((s) => s.toggleVideo);
  const toggleScreenShare = useP2PCallStore((s) => s.toggleScreenShare);
  const switchCamera = useP2PCallStore((s) => s.switchCamera);
  const isNativeVideo = useP2PCallStore((s) => s.isNativeVideo);
  const endCall = useP2PCallStore((s) => s.endCall);
  const declineCall = useP2PCallStore((s) => s.declineCall);
  const myId = useAuthStore((s) => s.user?.id);
  const isMobile = useIsMobile();

  const otherUserId = activeCall ? (activeCall.caller_id === myId ? activeCall.receiver_id : activeCall.caller_id) : undefined;
  const dmChannel = useDMStore((s) => s.channels.find((ch) => ch.other_user.id === otherUserId));

  const isVideo = activeCall?.call_type === "video";
  const isRinging = activeCall?.status === "ringing";
  // Only a phone or tablet has two cameras to flip between, and sharing a screen has no camera
  // to flip at all.
  const canSwitchCamera = isCapacitor() && isVideo && isVideoOn && !isScreenSharing;
  // A natively drawn call has no screen capture behind it: iOS shares a screen through the
  // broadcast extension, which is wired to channel voice, not to a p2p peer connection.
  const canShareScreen = !isNativeVideo;

  function handleEnd() {
    const current = useP2PCallStore.getState().activeCall;
    if (!current || current.id !== activeCall?.id || current.status !== activeCall.status) return;
    if (isRinging && activeCall) declineCall(activeCall.id);
    else endCall();
  }

  // The DM itself is the call's chat; the ongoing-call bar (phone) or the tab (desktop) leads back.
  function openChat() {
    if (!dmChannel) return;
    useUIStore.getState().openTab(dmChannel.id, "dm", dmChannel.other_user.display_name ?? dmChannel.other_user.username);
  }

  return (
    <div key={activeCall?.id} className="vcb">
      <div className="vcb-inner p2p-controls" role="toolbar" aria-label={t("callControls")}>
        {!minimal && (
          <>
            <MicControl variant="room" onToggleMute={toggleMute} showOptions={false} />
            <DeafenControl variant="room" onToggleDeafen={toggleDeafen} showOptions={!isMobile} />

            {isVideo && (
              <button
                type="button"
                className={controlClass(ROOM.button, ROOM.off, !isVideoOn)}
                onClick={toggleVideo}
                title={t("toggleCamera")}
                aria-label={t("toggleCamera")}
                aria-pressed={!isVideoOn}
              >
                {isVideoOn ? (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
                  </svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M21 6.5l-4 4V7c0-.55-.45-1-1-1H9.82L21 17.18V6.5zM3.27 2L2 3.27 4.73 6H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.21 0 .39-.08.54-.18L19.73 21 21 19.73 3.27 2z" />
                  </svg>
                )}
              </button>
            )}

            {canSwitchCamera && (
              <button type="button" className={ROOM.button} onClick={switchCamera} title={t("switchCamera")} aria-label={t("switchCamera")}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M20 5h-3.17L15 3H9L7.17 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm-8 12a5 5 0 0 1-4.9-4H5.5l2.5-2.5L10.5 13H8.6a3.4 3.4 0 0 0 6.3.9l1.4 1.02A5 5 0 0 1 12 17zm4.9-5.5L14.4 9h1.9a3.4 3.4 0 0 0-6.3-.9L8.6 7.08A5 5 0 0 1 16.9 11h1.6l-1.6 1.6z" />
                </svg>
              </button>
            )}

            {canShareScreen && (
              <button
                type="button"
                className={controlClass(ROOM.button, ROOM.on, isScreenSharing)}
                onClick={toggleScreenShare}
                title={t("screenShare")}
                aria-label={t("screenShare")}
                aria-pressed={isScreenSharing}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M3 4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6v2H7a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2h-2v-2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H3zm9 4a1 1 0 0 1 1 1v2h2a1 1 0 1 1 0 2h-2v2a1 1 0 1 1-2 0v-2H9a1 1 0 1 1 0-2h2V9a1 1 0 0 1 1-1z" />
                </svg>
              </button>
            )}

            {dmChannel && <ChatControl variant="room" isOpen={false} onToggle={openChat} label={t("openChat")} />}
          </>
        )}

        <EndCallControl variant="room" onDisconnect={handleEnd} />
      </div>
    </div>
  );
}

export default P2PCallControls;
