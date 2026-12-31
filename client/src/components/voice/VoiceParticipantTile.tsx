/**
 * VoiceParticipantTile — Single participant tile in the voice room.
 *
 * Two display modes, both with the name under the avatar:
 * - Full (compact=false): the default grid; the watch button sits under the name
 * - Compact (compact=true): equal-width items with a small share indicator by the avatar
 *
 * Right-click opens VoiceUserContextMenu (volume slider, local/server mute/deafen).
 * No context menu for the local user.
 *
 * Name, avatar and mute/deafen come from the server's voice states. Whether the user is speaking
 * comes from the caller: the JS LiveKit room (VoiceParticipant) or the native iOS room
 * (NativeVoiceParticipant).
 * Visual states: speaking = green ring, muted = mic-off overlay, deafened = headphone-off overlay.
 * A sharing participant carries a watch button. The avatar opens the profile card, as every other
 * user's avatar in the app does.
 */

import { cameraSlot, mediaStyle, ShareLayoutContext } from "./mixedMediaLayout";
import { DirectCallContext, callIdentity } from "./directCall";
import { PrivateViewContext } from "./privateView";
import { useState, useCallback, useContext, type ReactNode } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useSoundboardStore } from "../../stores/soundboardStore";
import { IconHeadphonesMuted, IconMicMuted } from "../shared/Icons";
import VoiceUserContextMenu from "./VoiceUserContextMenu";
import VoiceParticipantLive from "./VoiceParticipantLive";
import UserAvatarButton from "../shared/UserAvatarButton";
import { identityToUser } from "../../utils/identityUser";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useMicMissing } from "../../hooks/useActiveAudio";
import { useSpeakingHold } from "../../hooks/useSpeakingHold";
import { resolveAssetUrl } from "../../utils/constants";

type VoiceParticipantTileProps = {
  userId: string;
  /** Speaking as reported, before the hold that stops the ring flickering between syllables. */
  rawSpeaking: boolean;
  /** Shown when the server has no voice state for the user yet. */
  fallbackName?: string;
  callMedia?: { muted: boolean; streaming: boolean };
  camera?: ReactNode;
  cameraAvailable?: boolean;
  /** Compact mode for screen share strip */
  compact?: boolean;
};

function VoiceParticipantTile({ userId, rawSpeaking, fallbackName, callMedia, camera, cameraAvailable, compact = false }: VoiceParticipantTileProps) {
  const isSpeaking = useSpeakingHold(rawSpeaking);

  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const voiceStates = useVoiceStore((s) => s.voiceStates);
  const currentUserId = useAuthStore((s) => s.user?.id);

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  // iOS has no right click and never turns a long press into one.
  const longPressMenu = useLongPressContextMenu();

  const channelStates = currentVoiceChannelId
    ? voiceStates[currentVoiceChannelId] ?? []
    : [];
  const voiceState = channelStates.find(
    (s) => s.user_id === userId
  );

  const call = useContext(DirectCallContext);
  const areas = useContext(ShareLayoutContext);
  const privateView = useContext(PrivateViewContext);
  const identity = call ? callIdentity(call, userId) : voiceState;
  const displayName = identity?.display_name || identity?.username || fallbackName || userId;
  const firstLetter = displayName.charAt(0).toUpperCase();
  const avatarUrl = identity?.avatar_url || "";
  const localMuted = useVoiceStore((s) => !!call && userId === currentUserId && s.isMuted);
  const localDeafened = useVoiceStore((s) => !!call && userId === currentUserId && s.isDeafened);
  const blocked = useP2PCallStore((s) => !!call && s.activeCall?.id === call.id && s.systemMuted && userId === currentUserId);
  const isMissing = useMicMissing();
  const isMuted = callMedia ? (userId === currentUserId ? localMuted || blocked || isMissing : callMedia.muted) : voiceState?.is_muted;
  const isDeafened = callMedia ? localDeafened : voiceState?.is_deafened;
  const isServerMuted = !call && !!voiceState?.is_server_muted;
  const isServerDeafened = !call && !!voiceState?.is_server_deafened;
  const isStreaming = callMedia?.streaming ?? voiceState?.is_streaming ?? false;

  const isLocalUser = userId === currentUserId;
  const playingSound = useSoundboardStore((s) => s.playingSound);
  const isPlayingSound = playingSound?.userId === userId;

  const avatarClass = `voice-participant-avatar${isSpeaking || isPlayingSound ? " speaking" : ""}`;

  const live = isStreaming ? <VoiceParticipantLive userId={userId} compact={compact || areas.has(cameraSlot(userId))} /> : null;
  const name = !privateView && <span className="voice-participant-name">{displayName}</span>;

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (isLocalUser) return;

      e.preventDefault();
      setCtxMenu({ x: e.clientX, y: e.clientY });
    },
    [isLocalUser]
  );

  // Deafened before muted; a moderator's flag in the server's colour, as in the sidebar.
  const showDeafened = isDeafened || isServerDeafened;
  const showMuted = isMuted || isServerMuted;
  const byServer = showDeafened ? isServerDeafened : isServerMuted;
  const overlay = (showDeafened || showMuted) ? (
    <div className={`voice-participant-overlay${byServer ? " by-server" : ""}`}>
      {showDeafened
        ? <IconHeadphonesMuted strokeWidth={2.5} />
        : <IconMicMuted strokeWidth={2.5} />
      }
    </div>
  ) : null;

  const avatarContent = avatarUrl ? (
    <img
      src={resolveAssetUrl(avatarUrl)}
      alt={displayName}
      style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }}
    />
  ) : (
    firstLetter
  );

  const avatar = (
    <div className={avatarClass}>
      {avatarContent}
      {overlay}
    </div>
  );
  // Before the server reports the user there is no identity to show a card for.
  const avatarSlot = camera ? (
    <div data-camera-id={userId} data-media-name={displayName}
      className={`voice-camera-frame${isSpeaking || isPlayingSound ? " speaking" : ""}`}>
      {camera}
      {overlay}
      <span aria-hidden="true" className="media-drop-outline" />
    </div>
  ) : (identity ? (
    <UserAvatarButton user={identityToUser(identity)} label={displayName}>
      {avatar}
    </UserAvatarButton>
  ) : (
    avatar
  ));

  const contextMenu = ctxMenu ? (
    <VoiceUserContextMenu
      userId={userId}
      allowModeration={!call}
      cameraAvailable={cameraAvailable}
      username={identity?.username ?? fallbackName ?? userId}
      displayName={displayName}
      avatarUrl={avatarUrl}
      position={ctxMenu}
      onClose={() => setCtxMenu(null)}
    />
  ) : null;

  return (
    <>
      <div
        className={compact ? "voice-participant-compact" : "voice-participant"}
        style={camera && !compact ? mediaStyle(areas.get(cameraSlot(userId))) : undefined}
        data-preview={privateView?.preview === userId || undefined}
        aria-label={privateView ? displayName : undefined}
        role={privateView ? "group" : undefined}
        onContextMenu={handleContextMenu}
        {...longPressMenu}
      >
        <div className={compact ? "voice-participant-compact-id" : "voice-participant-id"}>
          {avatarSlot}
          {compact && name}
        </div>
        {compact ? live : <div className="voice-participant-caption">{name}{live}</div>}
      </div>
      {contextMenu}
    </>
  );
}

export default VoiceParticipantTile;
