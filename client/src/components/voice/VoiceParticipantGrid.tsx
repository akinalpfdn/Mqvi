/**
 * VoiceParticipantGrid — Renders all participants in the voice room.
 *
 * Layouts:
 * 1. Full (no screen share): flex-1, participants in centered grid
 * 2. Compact (screen share active): fixed-height strip at bottom
 * 3. Mixed: camera and share panels above a full-width strip of audio participants
 *
 * Participants come from the JS LiveKit room, except in the mobile apps: voice runs in the native room there
 * and the JS room never connects, so it would list one nameless local participant. The server's
 * voice states for the channel are the list instead, as the sidebar already uses them.
 *
 * Observe camera publications once per grid. Screen shares stay watch-on-demand.
 */

import { DirectCallContext } from "./directCall";
import { useNativeCameraLayout } from "../../hooks/useNativeCameraLayout";
import { useContext, useMemo, useState, type ReactNode } from "react";
import { Track } from "livekit-client";
import { useParticipants, useTracks } from "@livekit/components-react";
import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { isScreenShareIdentity } from "../../utils/constants";
import { usesNativeVoice } from "../../utils/nativePlugins";
import type { VoiceState } from "../../types";
import ShareCameraStage from "./ShareCameraStage";
import ParticipantStage from "./ParticipantStage";
import { PrivateViewContext, usePrivateView } from "./privateView";
import VoiceParticipant from "./VoiceParticipant";
import NativeVoiceParticipant from "./NativeVoiceParticipant";

const NO_STATES: VoiceState[] = [];

type GridProps = {
  shareIds?: string[];
  /** Keep the share view and its floating toolbar mounted across layout changes. */
  children?: ReactNode;
};

type ParticipantLayoutProps = GridProps & {
  ids: string[];
  visibleCameras: string[];
  renderTiles: (compact: (id: string) => boolean, focused: (id: string) => boolean, toggle: (id: string) => void) => ReactNode[];
};

function ParticipantLayout({ ids, visibleCameras, shareIds: rendered, children, renderTiles }: ParticipantLayoutProps) {
  const { t } = useTranslation("voice");
  const watching = useVoiceStore((s) => s.watchingScreenShares);
  const hasScreenShare = Object.values(watching).some(Boolean);
  // Reserve only previously visible slots during the existing share-watch grace.
  // An explicit stop or grace expiry removes the watch. A returning track can
  // arrive at a different index in LiveKit's list.
  const [previous, setPrevious] = useState(rendered);
  const shareIds = previous && rendered && previous.every((id) => watching[id]) &&
    rendered.every((id) => previous.includes(id)) ? previous : rendered;
  if (previous !== shareIds) setPrevious(shareIds);
  const shareKey = shareIds?.length ? JSON.stringify(shareIds) : undefined;
  const [selection, setSelection] = useState<{ id: string | null; share?: string } | null>(null);
  // One share starts large. Multiple shares start tiled with all visible cameras.
  const valid = selection && selection.share === shareKey && (!selection.id || visibleCameras.includes(selection.id));
  if (selection && !valid) setSelection(null);
  const focused = valid ? selection.id : (shareIds?.length ?? 0) > 1 ? visibleCameras[0] ?? null : null;
  const expanded = !!shareKey && !!focused;
  const isFocused = (id: string) => expanded ? visibleCameras.includes(id) : focused === id;
  const toggle = (id: string) => setSelection({ id: isFocused(id) ? null : id, share: shareKey });
  const cameraPair = ids.length === 2 && visibleCameras.length === 2 ? JSON.stringify(ids) : undefined;
  const compact = !!focused || hasScreenShare;
  const view = usePrivateView(ids, !!cameraPair, compact);
  const isCompact = (id: string) => compact && !isFocused(id);
  const tiles = renderTiles(isCompact, isFocused, toggle);
  const allowGridDrag = !view?.preview && visibleCameras.length > 1 && (!cameraPair || compact);
  const mixed = !!shareKey && visibleCameras.length > 0;
  const draggable = mixed || (shareIds?.length ?? 0) > 1 || allowGridDrag;
  const dragKey = draggable ? JSON.stringify([shareIds, visibleCameras, focused]) : undefined;
  const [order, setOrder] = useState<string[]>([]);
  const byId = order.length && allowGridDrag ? new Map(ids.map((id, i) => [id, tiles[i]])) : null;
  const participants = byId ? [...new Set([...order.filter((id) => byId.has(id)), ...ids])] : ids;

  function swapCameras(from: string, to: string) {
    if (focused === from || focused === to) {
      toggle(focused === from ? to : from);
      return;
    }
    setOrder(participants.map((id) => id === from ? to : id === to ? from : id));
  }

  const ordered = byId ? participants.map((id) => byId.get(id)) : tiles;
  const strip = expanded ? ordered.filter((_, i) => isCompact(participants[i])) : [];
  return (
    <ShareCameraStage share={children} shareIds={shareIds} cameraIds={visibleCameras} expanded={expanded}
      dragKey={dragKey} onSwap={swapCameras}
      onToggle={mixed ? () => toggle(focused ?? visibleCameras[0]) : undefined}>
      <PrivateViewContext.Provider value={view}>
        {ids.length > 0 ? (
          <ParticipantStage count={ids.length} cameraPair={view ? undefined : cameraPair}
            focused={focused} watching={hasScreenShare}>
            {expanded ? ordered.filter((_, i) => !isCompact(participants[i])) : ordered}
          </ParticipantStage>
        ) : !hasScreenShare && <div className="voice-room-loading"><p>{t("noOneInVoice")}</p></div>}
        {strip.length > 0 && <div className="voice-grid-strip">{strip}</div>}
      </PrivateViewContext.Provider>
    </ShareCameraStage>
  );
}

function RoomParticipants(props: GridProps) {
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

  return (
    <ParticipantLayout {...props}
      ids={participants.map((p) => p.identity)}
      visibleCameras={participants.filter((p) => byIdentity.has(p.identity) &&
        (p.isLocal || !hidden.has(p.identity))).map((p) => p.identity)}
      renderTiles={(compact, focused, toggle) =>
        participants.map((participant) => (
          <VoiceParticipant key={participant.identity} participant={participant}
            compact={compact(participant.identity)}
            focused={focused(participant.identity)}
            onFocusCamera={() => toggle(participant.identity)}
            cameraHidden={!participant.isLocal && hidden.has(participant.identity)}
            camera={byIdentity.get(participant.identity)} />
        ))
      }
    />
  );
}

function NativeParticipants(props: GridProps) {
  const states = useVoiceStore((s) =>
    s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] ?? NO_STATES : NO_STATES
  );

  const call = useContext(DirectCallContext);
  const ids = call?.group?.participants.map((p) => p.user_id) ??
    (call ? [call.caller_id, call.receiver_id] : states.map((state) => state.user_id));
  const hidden = useRoomCameraStore((s) => s.hidden);
  const native = useRoomCameraStore((s) => s.native);
  const register = useNativeCameraLayout(native?.front);

  return (
    <ParticipantLayout {...props}
      ids={ids}
      visibleCameras={ids.filter((id) => native?.cameras.includes(id) && !hidden.has(id))}
      renderTiles={(compact, focused, toggle) =>
        ids.map((id) => (
          <NativeVoiceParticipant key={id} userId={id} compact={compact(id)}
            focused={focused(id)} register={register}
            onFocus={() => toggle(id)}
            ratio={native?.ratios?.[id]} hidden={hidden.has(id)} camera={native?.cameras.includes(id) ?? false}
            direct={!!call} muted={native?.muted.includes(id) ?? false} />
        ))
      }
    />
  );
}

function VoiceParticipantGrid(props: GridProps) {
  return usesNativeVoice() ? <NativeParticipants {...props} /> : <RoomParticipants {...props} />;
}

export default VoiceParticipantGrid;
