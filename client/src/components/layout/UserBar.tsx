/**
 * UserBar — User info, voice controls, and status picker at the bottom of the sidebar.
 * Shows mic/deafen/camera/screen/disconnect when in voice, status picker on avatar click.
 */

import { useState, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { isCapacitor } from "../../utils/constants";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { useAuthStore } from "../../stores/authStore";
import { DirectCallStatus } from "./CallStatus";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { channelNameIn, useChannelStore } from "../../stores/channelStore";
import { useServerStore } from "../../stores/serverStore";
import Avatar from "../shared/Avatar";
import MemberCard from "../members/MemberCard";
import GameShareRow from "../voice/GameShareRow";
import MicSilentRow from "../voice/MicSilentRow";
import MicControl from "../voice/controls/MicControl";
import DeafenControl from "../voice/controls/DeafenControl";
import CameraControl from "../voice/controls/CameraControl";
import ScreenShareControl from "../voice/controls/ScreenShareControl";
import SoundboardControl from "../voice/controls/SoundboardControl";
import EndCallControl from "../voice/controls/EndCallControl";
import { useMicSilenceStore } from "../../stores/micSilenceStore";
import type { NoiseReductionMode } from "../../stores/slices/voiceSettingsSlice";

/** Slider order, quietest processing first. Drives both the stops and the thumb position. */
const NOISE_REDUCTION_MODES: readonly NoiseReductionMode[] = ["off", "standard", "strong"];

type UserBarProps = {
  settingsHeader?: boolean;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onToggleScreenShare: () => void;
  onDisconnect: () => void;
};

function UserBar({
  settingsHeader = false,
  onToggleMute,
  onToggleDeafen,
  onToggleScreenShare,
  onDisconnect,
}: UserBarProps) {
  const { t } = useTranslation("voice");
  const { t: tc } = useTranslation("common");
  const compact = !useIsMobile() && !settingsHeader && !isCapacitor();
  const user = useAuthStore((s) => s.user);
  const manualStatus = useAuthStore((s) => s.manualStatus);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const isStreaming = useVoiceStore((s) => s.isStreaming);
  // A share runs either in the browser (getDisplayMedia) or in the native helper ("Smooth Video",
  // and "Sharp Video" on an HDR display) — one sharing concept, so the button reflects either.
  const isNativeCapturing = useVoiceStore((s) => s.isNativeCapturing);
  const isSharing = isStreaming || isNativeCapturing;
  const openSettings = useSettingsStore((s) => s.openSettings);
  const isCall = useVoiceStore((s) => s.voiceTarget?.kind === "call");
  const isMicSilent = useMicSilenceStore((s) => s.isSilent);

  const noiseReductionMode = useVoiceStore((s) => s.noiseReductionMode);
  const setNoiseReductionMode = useVoiceStore((s) => s.setNoiseReductionMode);

  // Drag the thumb, not just tap a stop. Pointer capture is what makes it work once the pointer
  // leaves the track: without it the stop buttons swallow the moves and the drag dies on the
  // first boundary.
  const nrSliderRef = useRef<HTMLDivElement | null>(null);
  const [nrDragging, setNrDragging] = useState(false);

  const nrModeAt = useCallback((clientX: number): NoiseReductionMode | null => {
    const rect = nrSliderRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    const ratio = (clientX - rect.left) / rect.width;
    const index = Math.floor(ratio * NOISE_REDUCTION_MODES.length);
    return NOISE_REDUCTION_MODES[Math.min(NOISE_REDUCTION_MODES.length - 1, Math.max(0, index))];
  }, []);

  const handleNrPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      nrSliderRef.current?.setPointerCapture(e.pointerId);
      setNrDragging(true);
      const mode = nrModeAt(e.clientX);
      if (mode) setNoiseReductionMode(mode);
    },
    [nrModeAt, setNoiseReductionMode]
  );

  const handleNrPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!nrDragging) return;
      const mode = nrModeAt(e.clientX);
      // Guarded: dragging within one stop would otherwise write the same value every frame.
      if (mode && mode !== useVoiceStore.getState().noiseReductionMode) setNoiseReductionMode(mode);
    },
    [nrDragging, nrModeAt, setNoiseReductionMode]
  );

  const endNrDrag = useCallback(() => setNrDragging(false), []);
  const rtt = useVoiceStore((s) => s.rtt);
  const isReconnecting = useVoiceStore((s) => s.voiceReconnectingSince !== null);
  const isInVoice = isCall || !!currentVoiceChannelId;
  // Connected voice channel name
  const categories = useChannelStore((s) => s.categories);
  const activeServer = useServerStore((s) => s.activeServer);
  const voiceChannelName = channelNameIn(categories, currentVoiceChannelId);

  // Own profile card state
  const userRowRef = useRef<HTMLDivElement>(null);
  const [ownCardPos, setOwnCardPos] = useState<{ top: number; left: number } | null>(null);

  // Ping color: green < 100ms, yellow 100-200ms, red > 200ms
  const pingColor = rtt <= 0 ? "" : rtt < 100 ? "ub-ping-good" : rtt < 200 ? "ub-ping-mid" : "ub-ping-bad";

  function openOwnCard() {
    if (!userRowRef.current) return;
    const rect = userRowRef.current.getBoundingClientRect();
    setOwnCardPos({ top: rect.top - 6, left: rect.left });
  }

  // Status dot color based on manual status preference
  const statusDotClass =
    manualStatus === "online"
      ? "ub-dot-online"
      : manualStatus === "idle"
        ? "ub-dot-idle"
        : manualStatus === "dnd"
          ? "ub-dot-dnd"
          : "ub-dot-offline";

  if (!user) return null;

  const disconnect = (
    <EndCallControl variant="userBar" onDisconnect={isCall ? () => useP2PCallStore.getState().endCall() : onDisconnect} tourId="voice-disconnect" />
  );
  const audioControls = (
    <>
      <MicControl variant="userBar" onToggleMute={onToggleMute} tourId="voice-mic" />
      <DeafenControl variant="userBar" onToggleDeafen={onToggleDeafen} tourId="voice-deafen" />
    </>
  );

  return (
    <div className={compact ? "user-bar user-bar-desktop" : "user-bar"}>
      {/* Voice controls row — shown above user info when connected */}
      {isInVoice && (
        <div className={compact ? "ub-voice-row ub-compact" : "ub-voice-row"} data-tour="voice-panel">
          <div className="ub-voice-heading">
            <div className="ub-voice-details">
              <div className="ub-voice-info">
                <span className="ub-voice-label">
                  {isCall ? <DirectCallStatus /> : t(isReconnecting ? "voiceReconnecting" : compact ? "connected" : "voiceConnected")}
                </span>
                {!isReconnecting && rtt > 0 && (
                  <span className={`ub-ping-tooltip ub-ping-value ${pingColor}`}>{rtt} ms</span>
                )}
              </div>
              {voiceChannelName && (
                <div className="ub-voice-channel">
                  {activeServer ? `${activeServer.name} / ` : ""}{voiceChannelName}
                </div>
              )}
            </div>
            {compact && disconnect}
          </div>
          {/* Noise Reduction toggle */}
          <div className="ub-nr-row" data-tour="voice-noise">
            <div className="ub-nr-label">
              {!compact && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19V6l12-3v13M9 19c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2zM21 16c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2z" />
              </svg>}
              <span>{t("noiseReduction")}</span>
            </div>
            {/* Three stops rather than a switch: the reason to touch this is "my noise is getting
                through, try the stronger one", and a binary control can neither show that a third
                mode exists nor reach it. Each stop is its own radio, so any mode is one tap away
                and nothing depends on invisible history. */}
            <div
              ref={nrSliderRef}
              className={`ub-nr-slider ub-nr-${noiseReductionMode}${nrDragging ? " dragging" : ""}`}
              role="radiogroup"
              aria-label={t("noiseReduction")}
              onPointerDown={handleNrPointerDown}
              onPointerMove={handleNrPointerMove}
              onPointerUp={endNrDrag}
              onLostPointerCapture={endNrDrag}
            >
              <span className="ub-nr-thumb" aria-hidden="true" />
              {NOISE_REDUCTION_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="ub-nr-stop"
                  role="radio"
                  aria-checked={noiseReductionMode === mode}
                  aria-label={t(`noiseReduction_${mode}`)}
                  data-label={t(`noiseReduction_${mode}`)}
                  // Keyboard only — `detail` is 0 for Enter/Space and ≥1 for a real click. The
                  // container already handled the pointer on pointerdown, and re-applying here is
                  // not the no-op it looks like: if that selection was refused in between (Strong
                  // on hardware GTCRN cannot run), this fires on pointerup and puts the refused
                  // mode straight back, leaving the slider showing something that is not running.
                  onClick={(e) => {
                    if (e.detail === 0) setNoiseReductionMode(mode);
                  }}
                />
              ))}
            </div>
          </div>
          {/* The mic stayed silent after being reopened. Renders nothing otherwise. */}
          <MicSilentRow />
          {/* The game you're playing, if any — one click, no picker. Renders nothing otherwise. */}
          <GameShareRow
            isInVoice={!!currentVoiceChannelId}
            isSharing={isSharing}
            onFallbackShare={onToggleScreenShare}
          />

          <div className="ub-voice-btns">
            <CameraControl variant="userBar" options={compact ? "context" : "arrow"} />
            <ScreenShareControl variant="userBar" options={compact ? "context" : "arrow"} onToggleScreenShare={onToggleScreenShare} tourId="voice-share" />
            <SoundboardControl variant="userBar" tourId="voice-soundboard" />
            {!compact && disconnect}
          </div>
        </div>
      )}

      {/* User avatar + settings */}
      {!isInVoice && isMicSilent && (
        <div className="ub-voice-row">
          <MicSilentRow />
        </div>
      )}
      <div className="ub-main">
        <div
          ref={userRowRef}
          className="ub-user"
          onClick={openOwnCard}
          role={settingsHeader ? "button" : undefined}
          tabIndex={settingsHeader ? 0 : undefined}
          onKeyDown={settingsHeader ? (event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openOwnCard(); }
          } : undefined}
          title={tc("userProfile")}
        >
          <div className="ub-avatar-wrap">
            <Avatar
              name={user.display_name || user.username}
              avatarUrl={user.avatar_url}
              size={settingsHeader ? 48 : 32}
              isCircle
            />
            <span className={`ub-status-dot ${statusDotClass}`} />
          </div>
        </div>

        {settingsHeader && (
          <button className="phone-pref-profile" data-tour="settings-profile" aria-label={tc("settings:profile")} onClick={() => openSettings("profile")}>
            <strong>{user.display_name || user.username}</strong>
            <span>@{user.username}</span>
          </button>
        )}
        {!settingsHeader && audioControls}

        {/* Settings button — no section, so mobile lands on the nav rather than on Profile */}
        <button
          className="ub-ctrl ub-settings"
          onClick={() => openSettings()}
          data-tour="user-settings"
          title={tc("settings")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8.3-3.7a1.5 1.5 0 0 1 .3 1.7l-.9 1.5a1.5 1.5 0 0 1-1.6.7l-1.1-.2a7 7 0 0 1-1.2.7l-.3 1.1a1.5 1.5 0 0 1-1.4 1h-1.8a1.5 1.5 0 0 1-1.4-1l-.3-1.1a7 7 0 0 1-1.2-.7l-1.1.2a1.5 1.5 0 0 1-1.6-.7l-.9-1.5a1.5 1.5 0 0 1 .3-1.7l.8-.9V10a7 7 0 0 1 0-1.4l-.8-.9a1.5 1.5 0 0 1-.3-1.7l.9-1.5a1.5 1.5 0 0 1 1.6-.7l1.1.2a7 7 0 0 1 1.2-.7l.3-1.1a1.5 1.5 0 0 1 1.4-1h1.8a1.5 1.5 0 0 1 1.4 1l.3 1.1a7 7 0 0 1 1.2.7l1.1-.2a1.5 1.5 0 0 1 1.6.7l.9 1.5a1.5 1.5 0 0 1-.3 1.7l-.8.9a7 7 0 0 1 0 1.4l.8.9z" />
          </svg>
        </button>
      </div>

      {settingsHeader && <div className="phone-pref-audio">{audioControls}</div>}

      {/* Own profile card — status picker lives here */}
      {ownCardPos && (
        <MemberCard
          user={user}
          source={userRowRef}
          position={ownCardPos}
          onClose={() => setOwnCardPos(null)}
        />
      )}
    </div>
  );
}

export default UserBar;
