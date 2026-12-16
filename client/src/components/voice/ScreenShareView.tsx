/**
 * ScreenShareView — Manages and renders active screen share tracks.
 *
 * Layout: 0 tracks = hidden, 1 = single panel, 2 = split view with resize handle,
 * 3+ = CSS grid. Split view supports vertical/horizontal toggle and draggable ratio.
 *
 * splitRatio and layoutMode are component-local state (not Zustand) because they
 * are transient UI state that should reset when screen shares change.
 *
 * In native voice (the mobile apps) the page's room has no tracks: the shares come from the native
 * room (nativeScreenShares), which also draws them, into the boxes laid out here.
 */

import { DirectCallContext, callIdentity } from "./directCall";
import { useState, useRef, useCallback, useMemo, useContext } from "react";
import { isTrackReference, useTracks } from "@livekit/components-react";
import { Track } from "livekit-client";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import { resolveUserId, shareEngine } from "../../utils/constants";
import { usesNativeVoice } from "../../utils/nativePlugins";
import { useNativeScreenShareLayout } from "../../hooks/useNativeScreenShareLayout";
import ScreenSharePanel, { type ScreenShareItem } from "./ScreenSharePanel";
import ScreenShareResizeHandle from "./ScreenShareResizeHandle";

type LayoutMode = "vertical" | "horizontal";

/** Split ratio bounds — each panel gets at least 20% */
const MIN_RATIO = 20;
const MAX_RATIO = 80;
const DEFAULT_RATIO = 50;
/** The panel's border radius in globals.css, so the native view's corners follow the CSS ones. */
const SHARE_CORNER_RADIUS = 8;

function ScreenShareView() {
  const call = useContext(DirectCallContext);
  const { t } = useTranslation("voice");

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
    if (isNative) {
      const seen = new Set<string>();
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
      .filter((t) => watchingScreenShares[resolveUserId(t.participant.identity)] ?? false)
      .map((t) => {
        const userId = resolveUserId(t.participant.identity);
        const state = call ? callIdentity(call, userId) : channelVoiceStates?.find((v) => v.user_id === userId);
        return {
          kind: "web" as const,
          key: t.participant.identity,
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

  const [layoutMode, setLayoutMode] = useState<LayoutMode>("vertical");
  const [splitRatio, setSplitRatio] = useState(DEFAULT_RATIO);

  // Container ref for converting pixel deltas to percentages
  const containerRef = useRef<HTMLDivElement>(null);

  // Reset ratio when dropping back to single track
  if (screenShareTracks.length < 2 && splitRatio !== DEFAULT_RATIO) {
    setSplitRatio(DEFAULT_RATIO);
  }

  // Convert pixel delta to percentage and clamp within bounds
  const handleResize = useCallback(
    (delta: number) => {
      if (!containerRef.current) return;

      const containerSize =
        layoutMode === "vertical"
          ? containerRef.current.clientHeight
          : containerRef.current.clientWidth;

      if (containerSize === 0) return;

      const deltaPercent = (delta / containerSize) * 100;
      setSplitRatio((prev) =>
        Math.max(MIN_RATIO, Math.min(MAX_RATIO, prev + deltaPercent))
      );
    },
    [layoutMode]
  );

  const handleToggleLayout = useCallback(() => {
    setLayoutMode((prev) => (prev === "vertical" ? "horizontal" : "vertical"));
  }, []);

  if (screenShareTracks.length === 0) return null;

  const panelHandlers = { onNativeBox: handleNativeBox, onCinemaChange: handleCinemaChange };

  // Single track — full area
  if (screenShareTracks.length === 1) {
    return (
      <div ref={setViewEl} className="screen-share-view">
        <ScreenSharePanel share={screenShareTracks[0]} {...panelHandlers} />
      </div>
    );
  }

  // Two tracks — split view with resize handle
  if (screenShareTracks.length === 2) {
    const isVertical = layoutMode === "vertical";
    const splitClass = `screen-share-split ${isVertical ? "vertical" : "horizontal"}`;

    return (
      <div ref={setViewEl} className="screen-share-view">
        {/* Layout toggle — shows icon for the mode it will switch TO */}
        <button
          onClick={handleToggleLayout}
          className="screen-share-toggle"
          title={t("toggleLayout")}
        >
          {isVertical ? (
            <svg
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 3v18M3.75 3h16.5a.75.75 0 01.75.75v16.5a.75.75 0 01-.75.75H3.75a.75.75 0 01-.75-.75V3.75A.75.75 0 013.75 3z"
              />
            </svg>
          ) : (
            <svg
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 12h18M3.75 3h16.5a.75.75 0 01.75.75v16.5a.75.75 0 01-.75.75H3.75a.75.75 0 01-.75-.75V3.75A.75.75 0 013.75 3z"
              />
            </svg>
          )}
        </button>

        {/* Split container — flex ratio determines panel sizes */}
        <div ref={containerRef} className={splitClass}>
          <div style={{ flex: splitRatio }} className="screen-share-pane">
            <ScreenSharePanel share={screenShareTracks[0]} {...panelHandlers} />
          </div>

          <ScreenShareResizeHandle
            direction={layoutMode}
            onResize={handleResize}
          />

          <div style={{ flex: 100 - splitRatio }} className="screen-share-pane">
            <ScreenSharePanel share={screenShareTracks[1]} {...panelHandlers} />
          </div>
        </div>
      </div>
    );
  }

  // 3+ tracks — equal-size CSS grid (2 columns, auto rows)
  return (
    <div ref={setViewEl} className="screen-share-view">
      <div className="screen-share-grid">
        {screenShareTracks.map((share) => (
          <div key={share.key} className="screen-share-pane">
            <ScreenSharePanel share={share} {...panelHandlers} />
          </div>
        ))}
      </div>
    </div>
  );
}

export default ScreenShareView;
