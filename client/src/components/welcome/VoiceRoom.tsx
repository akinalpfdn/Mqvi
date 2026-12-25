import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Glyph from "./Glyph";
import VoiceBar from "./VoiceBar";
import type { Motion } from "./useEntrances";
import VoiceTile from "./VoiceTile";

type Props = {
  isSharing: boolean;
  isWatching: boolean;
  isPhone?: boolean;
  isBarHidden?: boolean;
  hasUnread?: boolean;
  /** The stream has just been opened. */
  isStreamNew: boolean;
  motion?: Motion;
  /** What the friend is showing. */
  children: ReactNode;
};

/** The voice room: the friend and the visitor, and the friend's stream once it is watched. */
export default function VoiceRoom({ isSharing, isWatching, isPhone, isBarHidden, hasUnread, isStreamNew, motion, children }: Props) {
  const { t } = useTranslation("welcome");
  const tiles = (
    <>
      <VoiceTile name={t("friend")} isSpeaking isLive={isSharing} isCompact={isWatching}
        watchSpot={isPhone ? "phone-watch" : "watch"} />
      <VoiceTile name={t("you")} isMuted isCompact={isWatching} />
    </>
  );
  const isFloating = isWatching && !isPhone;

  return (
    <div className="voice-room-content" data-fresh={motion}>
      <div className="share-camera-stage">
        {isWatching && (
          <div className="screen-share-view" data-fresh={isStreamNew ? "pop" : undefined}>
            <div className="screen-share-pane">
              <div className="screen-share-panel">
                {children}
                <div className="screen-share-panel-overlay">
                  <span className="screen-share-panel-label">
                    <span className="screen-share-name">{t("friend")}</span>
                    <span className="vp-live-viewers"><Glyph name="eye" size={14} />1</span>
                  </span>
                  <div className="media-controls">
                    <button type="button" className="screen-share-panel-btn share-unwatch"><Glyph name="unwatch" /></button>
                    <button type="button" className="screen-share-panel-btn"><Glyph name="fullscreen" /></button>
                    <button type="button" className="screen-share-panel-btn"><span>•••</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
        {isFloating && <div className="vcb-anchor"><VoiceBar isFloating isHidden={isBarHidden} /></div>}
        {isWatching ? <div className="voice-grid-strip">{tiles}</div> : <div className="voice-room-grid" data-count="2">{tiles}</div>}
      </div>
      {!isFloating && <VoiceBar isPhone={isPhone} hasUnread={hasUnread} />}
    </div>
  );
}
