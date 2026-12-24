import { useTranslation } from "react-i18next";
import { IconMicMuted } from "../shared/Icons";
import Glyph from "./Glyph";

type Props = {
  name: string;
  isMuted?: boolean;
  isSpeaking?: boolean;
  isLive?: boolean;
  /** The small form, in the row under a watched stream. */
  isCompact?: boolean;
  watchSpot?: string;
};

/** Somebody in a voice room. */
export default function VoiceTile({ name, isMuted, isSpeaking, isLive, isCompact, watchSpot }: Props) {
  const { t } = useTranslation("voice");
  const avatar = (
    <div className={`voice-participant-avatar${isSpeaking ? " speaking welcome-speaking" : ""}`}>
      {name.charAt(0)}
      {isMuted && <div className="voice-participant-overlay"><IconMicMuted /></div>}
    </div>
  );
  const label = <span className="voice-participant-name">{name}</span>;

  if (isCompact) {
    return (
      <div className="voice-participant-compact">
        <div className="voice-participant-compact-id">{avatar}{label}</div>
        {isLive && <div className="vp-live"><button type="button" className="vp-stop-watch"><Glyph name="unwatch" size={36} /></button></div>}
      </div>
    );
  }
  return (
    <div className="voice-participant">
      <div className="voice-participant-id">{avatar}</div>
      <div className="voice-participant-caption">
        {label}
        {isLive && (
          <div className="vp-live">
            <button type="button" className="ub-game-btn" data-spot={watchSpot}>{t("watchScreenShare")}</button>
          </div>
        )}
      </div>
    </div>
  );
}
