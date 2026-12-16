/**
 * VoiceParticipantGrid — Renders all participants in the voice room.
 *
 * Layouts:
 * 1. Full (no screen share): flex-1, participants in centered grid
 * 2. Compact (screen share active): fixed-height strip at bottom
 * 3. Camera focus: one large tile above the compact participants
 *
 * Participants come from the JS LiveKit room, except in the mobile apps: voice runs in the native room there
 * and the JS room never connects, so it would list one nameless local participant. The server's
 * voice states for the channel are the list instead, as the sidebar already uses them.
 *
 * Observe camera publications once per grid. Screen shares stay watch-on-demand.
 */

import { DirectCallContext } from "./directCall";
import { useNativeCameraLayout } from "../../hooks/useNativeCameraLayout";
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Track } from "livekit-client";
import { useParticipants, useTracks } from "@livekit/components-react";
import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { isScreenShareIdentity } from "../../utils/constants";
import { usesNativeVoice } from "../../utils/nativePlugins";
import type { VoiceState } from "../../types";
import VoiceParticipant from "./VoiceParticipant";
import NativeVoiceParticipant from "./NativeVoiceParticipant";

const NO_STATES: VoiceState[] = [];

type ParticipantLayoutProps = {
  count: number;
  focused?: string | null;
  renderTiles: (compact: boolean) => ReactNode;
};

/** The empty message, the compact strip under a screen share, or the full grid. */
function ParticipantLayout({ count, focused, renderTiles }: ParticipantLayoutProps) {
  const { t } = useTranslation("voice");
  const watchingScreenShares = useVoiceStore((s) => s.watchingScreenShares);
  const focusGrid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (focused && focusGrid.current) focusGrid.current.scrollTop = 0;
  }, [focused]);
  const hasScreenShare = Object.values(watchingScreenShares).some(Boolean);

  if (count === 0) {
    // Don't show empty message when screen share is active
    if (hasScreenShare) return null;

    return (
      <div className="voice-room-loading">
        <p>{t("noOneInVoice")}</p>
      </div>
    );
  }

  if (focused) return <div ref={focusGrid} className="voice-camera-focus">{renderTiles(true)}</div>;

  // Compact strip below screen share
  if (hasScreenShare) {
    return <div className="voice-grid-strip">{renderTiles(true)}</div>;
  }

  // Full grid. Past eight people it fills from the top and scrolls: five columns of four rows on desktop,
  // two columns on phones (.voice-room-grid.crowded).
  return <div data-count={count} className={`voice-room-grid${count > 8 ? " crowded" : ""}`}>{renderTiles(false)}</div>;
}

function RoomParticipants() {
  const [focused, setFocused] = useState<string | null>(null);
  const hidden = useRoomCameraStore((s) => s.hidden);
  const allParticipants = useParticipants();
  const cameras = useTracks([Track.Source.Camera], { onlySubscribed: false });
  const byIdentity = useMemo(() => new Map(cameras
    .filter((ref) => !ref.publication.isMuted)
    .map((ref) => [ref.participant.identity, ref])), [cameras]);

  // Filter out the phones' native screen share sub-participants (identity ends with "_ss").
  // They are separate LiveKit connections that only publish screen share tracks.
  const participants = useMemo(
    () => allParticipants.filter((p) => !isScreenShareIdentity(p.identity)),
    [allParticipants]
  );

  // Don't restore focus automatically when a participant republishes.
  if (focused && (!byIdentity.has(focused) || hidden.has(focused) ||
    !participants.some((p) => p.identity === focused))) {
    setFocused(null);
  }

  return (
    <ParticipantLayout
      focused={focused}
      count={participants.length}
      renderTiles={(compact) =>
        participants.map((participant) => (
          <VoiceParticipant key={participant.identity} participant={participant}
            compact={compact && focused !== participant.identity}
            focused={focused === participant.identity}
            onFocusCamera={() => setFocused(focused === participant.identity ? null : participant.identity)}
            cameraHidden={!participant.isLocal && hidden.has(participant.identity)}
            camera={byIdentity.get(participant.identity)} />
        ))
      }
    />
  );
}

function NativeParticipants() {
  const states = useVoiceStore((s) =>
    s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] ?? NO_STATES : NO_STATES
  );

  const call = useContext(DirectCallContext);
  const ids = call ? [call.caller_id, call.receiver_id] : states.map((state) => state.user_id);
  const [focused, setFocused] = useState<string | null>(null);
  const hidden = useRoomCameraStore((s) => s.hidden);
  const native = useRoomCameraStore((s) => s.native);
  const register = useNativeCameraLayout(native?.front);
  if (focused && (!ids.includes(focused) || !native?.cameras.includes(focused) || hidden.has(focused))) {
    setFocused(null);
  }

  return (
    <ParticipantLayout
      count={ids.length}
      focused={focused}
      renderTiles={(compact) =>
        ids.map((id) => (
          <NativeVoiceParticipant key={id} userId={id} compact={compact && focused !== id}
            focused={focused === id} register={register}
            onFocus={() => setFocused(focused === id ? null : id)}
            ratio={native?.ratios?.[id]} hidden={hidden.has(id)} camera={native?.cameras.includes(id) ?? false}
            direct={!!call} muted={native?.muted.includes(id) ?? false} />
        ))
      }
    />
  );
}

function VoiceParticipantGrid() {
  return usesNativeVoice() ? <NativeParticipants /> : <RoomParticipants />;
}

export default VoiceParticipantGrid;
