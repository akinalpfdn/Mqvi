/**
 * VoiceControlBar — the call controls inside the voice room, for whoever has the sidebar (desktop)
 * or the drawer (mobile) closed. Same controls and state as the user bar, in the DM call bar's look.
 *
 * When it floats (see useControlBarFloats) it sits on the stream's bottom edge, above the strip of
 * participants, and fades after a few still seconds. Otherwise it stays in the layout below them.
 *
 * On a phone the row has no room for the option arrows and the soundboard: they move behind ⋯.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceActions } from "../../hooks/useVoiceActions";
import { useIdleVisibility } from "../../hooks/useIdleVisibility";
import MicControl from "./controls/MicControl";
import DeafenControl from "./controls/DeafenControl";
import ScreenShareControl from "./controls/ScreenShareControl";
import SoundboardControl from "./controls/SoundboardControl";
import EndCallControl from "./controls/EndCallControl";
import ChatControl from "./controls/ChatControl";
import MoreControl from "./controls/MoreControl";
import { useIsMobile } from "../../hooks/useMediaQuery";

const IDLE_FADE_MS = 3000;

type VoiceControlBarProps = {
  floats: boolean;
  /** The channel chat toggle. */
  chat?: { isOpen: boolean; onToggle: () => void };
};

function VoiceControlBar({ floats, chat }: VoiceControlBarProps) {
  const { t } = useTranslation("voice");
  const { toggleMute, toggleDeafen, toggleScreenShare, leaveVoice } = useVoiceActions();
  const [isHovered, setIsHovered] = useState(false);
  const isMobile = useIsMobile();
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
        <MicControl variant="room" onToggleMute={toggleMute} showOptions={!isMobile} />
        <DeafenControl variant="room" onToggleDeafen={toggleDeafen} showOptions={!isMobile} />
        <ScreenShareControl variant="room" onToggleScreenShare={toggleScreenShare} showOptions={!isMobile} />
        {!isMobile && <SoundboardControl variant="room" />}
        {chat && <ChatControl variant="room" isOpen={chat.isOpen} onToggle={chat.onToggle} />}
        {isMobile && <MoreControl variant="room" />}
        <EndCallControl variant="room" onDisconnect={leaveVoice} />
      </div>
    </div>
  );
}

export default VoiceControlBar;
