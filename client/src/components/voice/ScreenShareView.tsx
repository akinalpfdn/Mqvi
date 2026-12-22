/**
 * ScreenShareView — Manages and renders active screen share tracks.
 *
 * ShareCameraStage positions these stable panels alongside camera feeds.
 *
 * In native voice (the mobile apps) the page's room has no tracks: the shares come from the native
 * room (nativeScreenShares), which also draws them, into the boxes laid out here.
 */

import { DirectCallContext, callIdentity } from "./directCall";
import { useState, useLayoutEffect, useCallback, useMemo, useContext } from "react";
import { isTrackReference, useTracks } from "@livekit/components-react";
import { Track } from "livekit-client";
import { ShareLayoutContext, mediaStyle, shareSlot } from "./mixedMediaLayout";
import { useVoiceStore } from "../../stores/voiceStore";
import { resolveUserId, shareEngine } from "../../utils/constants";
import { usesNativeVoice } from "../../utils/nativePlugins";
import { useNativeScreenShareLayout } from "../../hooks/useNativeScreenShareLayout";
import ScreenSharePanel, { type ScreenShareItem } from "./ScreenSharePanel";
import type { ShareMenuPosition } from "./ScreenShareContextMenu";
/** The panel's border radius in globals.css, so the native view's corners follow the CSS ones. */
const SHARE_CORNER_RADIUS = 8;

function ScreenShareView({ onSharesChange }: { onSharesChange?: (keys: string[]) => void }) {
  const areas = useContext(ShareLayoutContext);
  const call = useContext(DirectCallContext);

  const watchingScreenShares = useVoiceStore((s) => s.watchingScreenShares);
  const isNative = usesNativeVoice();
  const nativeShares = useVoiceStore((s) => s.nativeScreenShares);
  const channelVoiceStates = useVoiceStore((s) =>
    s.currentVoiceChannelId ? s.voiceStates[s.currentVoiceChannelId] : undefined
  );

  // All screen share tracks (local + remote, no placeholders); none in native voice.
  const allScreenShareTracks = useTracks(
    [{ source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false }
  );

  // Filter to only shares the user is watching.
  // resolveUserId maps "_ss" sub-participant identities to the original user ID
  // so phone screen share tracks are matched correctly.
  const screenShareTracks = useMemo<ScreenShareItem[]>(() => {
    const seen = new Set<string>();
    if (isNative) {
      return nativeShares.flatMap((share) => {
        if (!(watchingScreenShares[share.userId] ?? false) || seen.has(share.userId)) return [];
        // One box per sharer: native draws by user.
        seen.add(share.userId);
        const state = call ? callIdentity(call, share.userId) : channelVoiceStates?.find((v) => v.user_id === share.userId);
        return [{
          kind: "native" as const,
          key: share.userId,
          userId: share.userId,
          displayName: state?.display_name || state?.username || share.userId,
          engine: shareEngine(share.trackName, share.identity),
        }];
      });
    }
    return allScreenShareTracks
      .filter(isTrackReference)
      .filter((t) => {
        const id = resolveUserId(t.participant.identity);
        if (!watchingScreenShares[id] || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((t) => {
        const userId = resolveUserId(t.participant.identity);
        const state = call ? callIdentity(call, userId) : channelVoiceStates?.find((v) => v.user_id === userId);
        return {
          kind: "web" as const,
          key: userId,
          userId,
          // The user's own name, as on native: a phone share's LiveKit participant is named by the
          // server with an English " (Screen)" suffix, which is not text the page may show.
          displayName: state?.display_name || state?.username || userId,
          engine: shareEngine(t.publication.trackName, t.participant.identity),
          trackRef: t,
        };
      });
  }, [call, isNative, nativeShares, channelVoiceStates, allScreenShareTracks, watchingScreenShares]);

  // Native voice: the boxes the native room draws into, and the panel in cinema mode if any.
  const [viewEl, setViewEl] = useState<HTMLDivElement | null>(null);
  const [nativeBoxes, setNativeBoxes] = useState<Record<string, HTMLElement>>({});
  const [cinema, setCinema] = useState<{ userId: string; el: HTMLElement } | null>(null);
  const handleNativeBox = useCallback((userId: string, el: HTMLElement | null) => {
    setNativeBoxes((prev) => {
      if (el) return prev[userId] === el ? prev : { ...prev, [userId]: el };
      if (!(userId in prev)) return prev;
      const next = { ...prev };
      delete next[userId];
      return next;
    });
  }, []);
  const handleCinemaChange = useCallback((userId: string, el: HTMLElement | null) => {
    setCinema((prev) => (el ? { userId, el } : prev?.userId === userId ? null : prev));
  }, []);
  // A cinema panel covers the screen, the other shares included; the page cannot cut those out of
  // it (they are boxes too), so only the cinema share is drawn.
  const drawnBoxes = useMemo(() => {
    if (!cinema) return nativeBoxes;
    const box = nativeBoxes[cinema.userId];
    return box ? { [cinema.userId]: box } : {};
  }, [cinema, nativeBoxes]);
  useNativeScreenShareLayout({
    active: isNative,
    clipEl: cinema?.el ?? viewEl,
    boxes: drawnBoxes,
    cornerRadius: cinema ? 0 : SHARE_CORNER_RADIUS,
  });

  // Watch intent can outlive a track. Report only rendered panels, keeping
  // the ID array stable across participant updates and layout changes.
  const ids = screenShareTracks.map((share) => share.key);
  const [menu, setMenu] = useState<{ key: string; position: ShareMenuPosition } | null>(null);
  if (menu && !ids.includes(menu.key)) setMenu(null);
  const [rendered, setRendered] = useState(ids);
  if (ids.length !== rendered.length || ids.some((id, i) => id !== rendered[i])) setRendered(ids);
  useLayoutEffect(() => { onSharesChange?.(rendered); }, [onSharesChange, rendered]);

  if (!screenShareTracks.length && !Object.values(watchingScreenShares).some(Boolean)) return null;
  return (
    <div ref={setViewEl} className="screen-share-view">
      {screenShareTracks.map((share) => (
        <div key={share.key} className="screen-share-pane" style={mediaStyle(areas.get(shareSlot(share.key)))}>
          <ScreenSharePanel share={share} onNativeBox={handleNativeBox} onCinemaChange={handleCinemaChange}
            ctxMenu={menu?.key === share.key ? menu.position : null}
            setCtxMenu={(position) => setMenu(position ? { key: share.key, position } : null)} />
        </div>
      ))}
    </div>
  );
}

export default ScreenShareView;
