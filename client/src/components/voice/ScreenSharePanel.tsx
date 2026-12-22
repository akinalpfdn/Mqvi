/**
 * ScreenSharePanel — Single screen share video panel.
 *
 * Renders a LiveKit VideoTrack with hover overlay (user name + fullscreen button),
 * Browser Fullscreen API support, and right-click context menu for independent
 * screen share audio volume control.
 *
 * In native voice (the mobile apps) the share is drawn by the native room over the web view: the
 * panel lays out an empty box for it instead of a <video>, and everything else stays the page's.
 * What the page draws over the box is cut out of the native view (useNativeOverlayLayout).
 */

import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import { VideoTrack } from "@livekit/components-react";
import type { TrackReference } from "@livekit/components-react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceStore } from "../../stores/voiceStore";
import type { ShareEngine } from "../../utils/constants";
import { useIsTouch } from "../../hooks/useMediaQuery";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useCinemaMode } from "../../hooks/useCinemaMode";
import { nativeStatsReader, trackStatsReader } from "../../hooks/useReceiverStats";
import ScreenShareContextMenu, { type ShareMenuPosition } from "./ScreenShareContextMenu";
import StreamStatsOverlay from "./StreamStatsOverlay";
import CinemaButton from "../shared/CinemaButton";
import type { RemoteVideoTrack } from "livekit-client";

/** A watched share: a track in the page's room, or a share the native voice room draws. */
export type ScreenShareItem = {
  /** Stable per share, for React. */
  key: string;
  /** The sharer, with a `{id}_ss` helper resolved. */
  userId: string;
  displayName: string;
  engine: ShareEngine | null;
} & ({ kind: "web"; trackRef: TrackReference } | { kind: "native" });

type ScreenSharePanelProps = {
  share: ScreenShareItem;
  /** Native shares: the box the native view is drawn into. Must keep its identity. */
  onNativeBox?: (userId: string, el: HTMLElement | null) => void;
  /** The panel while it is in cinema mode, null when it leaves. Must keep its identity. */
  onCinemaChange?: (userId: string, el: HTMLElement | null) => void;
};

function ScreenSharePanel({ share, onNativeBox, onCinemaChange }: ScreenSharePanelProps) {
  const { t } = useTranslation("voice");

  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useBackHandler(() => {
    if (document.fullscreenElement && document.fullscreenElement === containerRef.current) {
      void document.exitFullscreen().catch((error) => console.warn("Could not exit fullscreen", error));
    }
  }, isFullscreen);
  const isTouch = useIsTouch();
  const { isCinema, enter: enterCinema, exit: exitCinema } = useCinemaMode(containerRef);

  // Stop-watching control auto-hides after 3s of no pointer movement so it
  // never covers the stream. Shown on entry/movement, hidden on leave/idle.
  const [controlsVisible, setControlsVisible] = useState(false);
  const idleTimerRef = useRef<number>(0);

  // ─── Focus (double-click) ───
  const focusScreenShare = useVoiceStore((s) => s.focusScreenShare);
  const toggleWatchScreenShare = useVoiceStore((s) => s.toggleWatchScreenShare);
  const watchingCount = useVoiceStore(
    (s) => Object.keys(s.watchingScreenShares).length
  );

  // ─── Context Menu State ───
  const [ctxMenu, setCtxMenu] = useState<ShareMenuPosition | null>(null);
  const currentUser = useAuthStore((s) => s.user);
  const realUserId = share.userId;
  const isLocalUser = realUserId === currentUser?.id;
  const isNative = share.kind === "native";
  const webTrack = share.kind === "web" ? share.trackRef.publication.track : undefined;

  const nativeBoxRef = useCallback((el: HTMLDivElement | null) => onNativeBox?.(realUserId, el), [onNativeBox, realUserId]);

  // Fixed over the whole screen, the panel leaves the view's clip; the native view must follow it there.
  useEffect(() => {
    if (!isCinema) return;
    onCinemaChange?.(realUserId, containerRef.current);
    return () => onCinemaChange?.(realUserId, null);
  }, [isCinema, onCinemaChange, realUserId]);

  useEffect(() => {
    function handleFullscreenChange() {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    }

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => setControlsVisible(false), 3000);
  }, []);

  const hideControls = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = 0;
    }
    setControlsVisible(false);
  }, []);

  useEffect(() => () => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
  }, []);

  const handleFullscreenToggle = useCallback(() => {
    if (!containerRef.current) return;

    if (document.fullscreenElement) {
      document.exitFullscreen().catch((err: unknown) => {
        console.error("[ScreenSharePanel] Failed to exit fullscreen:", err);
      });
    } else {
      containerRef.current.requestFullscreen().catch((err: unknown) => {
        console.error("[ScreenSharePanel] Failed to enter fullscreen:", err);
      });
    }
  }, []);

  const statsMode = useVoiceStore((s) => s.streamStatsMode);
  const statsCorner = useVoiceStore((s) => s.streamStatsCorner);
  const readStats = useMemo(
    // A RemoteVideoTrack in the page's room; trackStatsReader turns down your own LocalVideoTrack.
    () => (isNative ? nativeStatsReader(realUserId) : trackStatsReader(webTrack as RemoteVideoTrack | undefined)),
    [isNative, realUserId, webTrack]
  );

  const displayName = share.displayName;

  // Double-click toggles fullscreen. When multiple streams are visible, also
  // focus this one so the fullscreen view is on the stream the user picked.
  // While fullscreen, double-click just exits (no focus change).
  // Native voice has no element fullscreen: Capacitor's Android WebView cancels it
  // (BridgeWebChromeClient.onShowCustomView) and the iPhone's WebView has none. Cinema mode is the
  // fullscreen there, so a double tap only focuses.
  const handleDoubleClick = useCallback(() => {
    if (!isFullscreen && watchingCount > 1) {
      focusScreenShare(realUserId);
    }
    if (!isNative) handleFullscreenToggle();
  }, [isFullscreen, isNative, watchingCount, focusScreenShare, realUserId, handleFullscreenToggle]);

  // Always suppress the browser/native context menu on the video: in fullscreen a <video> otherwise
  // shows the browser's own media menu (Save as…, Picture-in-Picture).
  //
  // Opens on your own share too. It used to be blocked there because the volume slider is
  // meaningless on it — but the stats switch lives in the same menu, so blocking it left the
  // overlay stuck on your own stream with no way to turn it off. The menu hides the volume section
  // instead.
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  }, []);

  return (
    <div
      ref={containerRef}
      data-share-id={share.key}
      data-media-name={displayName}
      className={`screen-share-panel${isCinema ? " cinema" : ""}${isNative ? " native" : ""}`}
      onContextMenu={handleContextMenu}
      onDoubleClick={handleDoubleClick}
      onMouseEnter={showControls}
      onMouseMove={showControls}
      onMouseLeave={hideControls}
    >
      {share.kind === "web" ? (
        <VideoTrack trackRef={share.trackRef} />
      ) : (
        <div ref={nativeBoxRef} className="screen-share-native-box" />
      )}

      {/* Keeps its own state, so its once-a-second tick never reaches the VideoTrack above. */}
      {statsMode !== "none" && (
        <StreamStatsOverlay
          read={readStats}
          mode={statsMode}
          corner={statsCorner}
        />
      )}


      {/* Stop-watching — centered bottom, hidden when pointer is idle so it
          doesn't obscure the stream. Not shown on your own shared screen. Only in fullscreen and
          cinema: otherwise the streamer's tile under the stream already has it (user decision). */}
      {!isLocalUser && (isFullscreen || isCinema) && (
        <button
          onClick={() => toggleWatchScreenShare(realUserId)}
          className={`screen-share-stop-btn${controlsVisible ? " visible" : ""}`}
          title={t("stopWatching")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12H9m12 0a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          {t("stopWatching")}
        </button>
      )}

      {/* Hover overlay with CSS opacity transition. The buttons live in a flex stack so the
          browser decides the gap between them — an offset computed from the other button's
          height is a collision waiting for a device we do not own. */}
      <div className="screen-share-panel-overlay">
        <span className="screen-share-panel-label">{displayName}</span>

        <div className="media-controls">
        {!isNative && (
        <button
          onClick={handleFullscreenToggle}
          className="screen-share-panel-btn"
          title={isFullscreen ? t("exitFullscreen") : t("fullscreen")}
        >
          {isFullscreen ? (
            <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
            </svg>
          ) : (
            <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
            </svg>
          )}
        </button>
        )}

        {isLocalUser && !isNative && (
          <button
            type="button"
            className="screen-share-panel-btn"
            aria-label={t("screenShareOptions")}
            title={t("screenShareOptions")}
            aria-expanded={!!ctxMenu}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setCtxMenu(ctxMenu ? null : { x: rect.right, y: rect.top - 6, above: true });
            }}
          >
            <span aria-hidden="true">•••</span>
          </button>
        )}
        {isTouch && (
          <CinemaButton isCinema={isCinema} onEnter={enterCinema} onExit={exitCinema} />
        )}
        </div>
      </div>

      {ctxMenu && (
        <ScreenShareContextMenu
          userId={realUserId}
          displayName={displayName}
          engine={share.engine}
          position={ctxMenu}
          isLocalUser={isLocalUser}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}

export default ScreenSharePanel;
