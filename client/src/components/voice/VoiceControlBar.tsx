/**
 * VoiceControlBar — the call controls inside the voice room, for whoever has the sidebar (desktop)
 * or the drawer (mobile) closed. Same controls and state as the user bar, in the DM call bar's look.
 *
 * While a share is being watched on a mouse-driven screen the bar floats over the stream and fades
 * after a few still seconds. On touch screens it always stays in the layout below the content: a
 * native share view is drawn over the page there and would hide anything floating on top of it.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import { useVoiceActions } from "../../hooks/useVoiceActions";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useIdleVisibility } from "../../hooks/useIdleVisibility";
import MicControl from "./controls/MicControl";
import DeafenControl from "./controls/DeafenControl";
import ScreenShareControl from "./controls/ScreenShareControl";
import SoundboardControl from "./controls/SoundboardControl";
import EndCallControl from "./controls/EndCallControl";

const IDLE_FADE_MS = 3000;

function VoiceControlBar() {
  const { t } = useTranslation("voice");
  const { toggleMute, toggleDeafen, toggleScreenShare, leaveVoice } = useVoiceActions();
  const hasMouse = useMediaQuery("(hover: hover) and (pointer: fine)");
  const isWatchingShare = useVoiceStore((s) => {
    const states = s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] : undefined;
    return !!states?.some((v) => v.is_streaming && s.watchingScreenShares[v.user_id]);
  });
  const [isHovered, setIsHovered] = useState(false);
  const floats = hasMouse && isWatchingShare;
  const isVisible = useIdleVisibility(floats, isHovered, IDLE_FADE_MS);

  const className = ["vcb", floats ? "vcb-floating" : "", isVisible ? "" : "vcb-hidden"]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={className}
      role="toolbar"
      aria-label={t("voiceControls")}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="vcb-inner p2p-controls">
        <MicControl variant="room" onToggleMute={toggleMute} />
        <DeafenControl variant="room" onToggleDeafen={toggleDeafen} />
        <ScreenShareControl variant="room" onToggleScreenShare={toggleScreenShare} />
        <SoundboardControl variant="room" />
        <EndCallControl variant="room" onDisconnect={leaveVoice} />
      </div>
    </div>
  );
}

export default VoiceControlBar;
