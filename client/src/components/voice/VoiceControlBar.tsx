/**
 * VoiceControlBar — the call controls inside the voice room, for whoever has the sidebar (desktop)
 * or the drawer (mobile) closed. Same controls and state as the user bar, in the DM call bar's look.
 *
 * When it floats (see useControlBarFloats) it sits on the stream's bottom edge, above the strip of
 * participants, and fades after a few still seconds. Otherwise it stays in the layout below them.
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

const IDLE_FADE_MS = 3000;

type VoiceControlBarProps = {
  floats: boolean;
  /** The channel chat toggle; omitted where the room has no chat panel (phones). */
  chat?: { isOpen: boolean; onToggle: () => void };
};

function VoiceControlBar({ floats, chat }: VoiceControlBarProps) {
  const { t } = useTranslation("voice");
  const { toggleMute, toggleDeafen, toggleScreenShare, leaveVoice } = useVoiceActions();
  const [isHovered, setIsHovered] = useState(false);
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
        {chat && <ChatControl variant="room" isOpen={chat.isOpen} onToggle={chat.onToggle} />}
        <EndCallControl variant="room" onDisconnect={leaveVoice} />
      </div>
    </div>
  );
}

export default VoiceControlBar;
