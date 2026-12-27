/**
 * VoiceControlBar — the call controls inside the voice room, for whoever has the sidebar (desktop)
 * or the drawer (mobile) closed. Same controls and state as the user bar, in the DM call bar's look.
 *
 * When it floats (see useControlBarFloats) it fades after a few still seconds.
 * Tiled media keeps a separate row so it never covers a panel's controls.
 *
 * On a phone the row has no room for the option arrows, the soundboard and the share button: they move
 * behind ⋯. In the phone app the deafen button also picks the audio output (AudioRouteControl).
 */

import { isCapacitor } from "../../utils/constants";
import { DirectCallContext } from "./directCall";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import CameraControl from "./controls/CameraControl";
import { DirectChatControl } from "./controls/DirectCallControls";
import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceUnread } from "../../stores/voiceMessageStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useVoiceActions } from "../../hooks/useVoiceActions";
import { useIdleVisibility } from "../../hooks/useIdleVisibility";
import { usesNativeVoice } from "../../utils/nativePlugins";
import AudioRouteControl from "./controls/AudioRouteControl";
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
  const serverMuted = useVoiceStore((s) => isMobile && (s.isServerMuted || s.isServerDeafened));
  const serverDeafened = useVoiceStore((s) => isMobile && s.isServerDeafened);
  const session = useVoiceStore((s) => isMobile ? s.voiceJoinId : null);
  // State, not a ref: the observer below needs the element once it exists.
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  const [hasOpenPopup, setHasOpenPopup] = useState(false);
  const call = useContext(DirectCallContext);
  const native = isCapacitor();
  const nativeCall = !!call && native;
  const mediaOptions = isMobile ? "none" : native ? "arrow" : "context";
  const channel = useVoiceStore((s) => s.currentVoiceChannelId);
  const unread = useVoiceUnread(channel);
  const isVisible = useIdleVisibility(floats, isHovered || hasOpenPopup, IDLE_FADE_MS, unread);

  // A control's popup (devices, quality, soundboard, ⋯) is drawn in a portal, outside the bar: with
  // the pointer resting on it the bar faded and left the popup floating alone. Every such control
  // marks its button aria-expanded while open, so the bar stays while one is.
  useEffect(() => {
    if (!barEl) return;
    const check = () => setHasOpenPopup(barEl.querySelector('[aria-expanded="true"]') !== null);
    const observer = new MutationObserver(check);
    observer.observe(barEl, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    return () => observer.disconnect();
  }, [barEl]);

  const className = ["vcb", floats ? "vcb-floating" : "", isVisible ? "" : "vcb-hidden"]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      key={session}
      ref={setBarEl}
      className={className}
      role="toolbar"
      aria-label={t("voiceControls")}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="vcb-inner p2p-controls" data-desktop={!isMobile && !native || undefined}>
        <MicControl variant="room" locked={serverMuted} onToggleMute={toggleMute} showOptions={!isMobile} />
        {isMobile && usesNativeVoice()
          ? <AudioRouteControl locked={serverDeafened} onToggleDeafen={toggleDeafen} />
          : <DeafenControl variant="room" locked={serverDeafened} onToggleDeafen={toggleDeafen} showOptions={!isMobile} />}
        <CameraControl variant="room" options={mediaOptions} />
        {!isMobile && <ScreenShareControl variant="room" onToggleScreenShare={toggleScreenShare} options={mediaOptions} />}
        {call && <DirectChatControl />}
        {!isMobile && <SoundboardControl variant="room" />}
        {chat && <ChatControl variant="room" unread={unread} isOpen={chat.isOpen} onToggle={chat.onToggle} />}
        {isMobile && <MoreControl variant="room" nativeCall={nativeCall} onToggleScreenShare={toggleScreenShare} />}
        <EndCallControl variant="room" onDisconnect={call ? () => useP2PCallStore.getState().endCall() : leaveVoice} />
      </div>
    </div>
  );
}

export default VoiceControlBar;
