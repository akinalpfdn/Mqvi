import { useTranslation } from "react-i18next";
import Avatar from "../../shared/Avatar";
import MediaToggleIcon from "../../voice/controls/MediaToggleIcon";
import Chevron from "../Chevron";
import Glyph from "../Glyph";

export default function DesktopUserBar({ inVoice, hasJustJoined }: { inVoice: boolean; hasJustJoined: boolean }) {
  const { t } = useTranslation("welcome");
  return (
    <div className="user-bar user-bar-desktop">
      {inVoice && (
          <div className="ub-voice-row ub-compact" data-fresh={hasJustJoined ? "rise" : undefined}>
            <div className="ub-voice-heading">
              <div className="ub-voice-details">
                <div className="ub-voice-info">
                  <span className="ub-voice-label">{t("voice:connected")}</span>
                  <span className="ub-ping-tooltip ub-ping-value ub-ping-good">18 ms</span>
                </div>
                <div className="ub-voice-channel">{t("server")} / {t("channels.voice")}</div>
              </div>
              <button type="button" className="ub-ctrl ub-end"><Glyph name="hangUp" /></button>
            </div>
            <div className="ub-nr-row">
              <div className="ub-nr-label"><span>{t("voice:noiseReduction")}</span></div>
              <div className="ub-nr-slider ub-nr-standard">
                <span className="ub-nr-thumb" />
                <button type="button" className="ub-nr-stop" />
                <button type="button" className="ub-nr-stop" />
                <button type="button" className="ub-nr-stop" />
              </div>
            </div>
            <div className="ub-voice-btns">
              <div className="ub-ctrl-group"><button type="button" className="ub-ctrl"><MediaToggleIcon kind="camera" off /></button></div>
              <div className="ub-ctrl-group"><button type="button" className="ub-ctrl"><Glyph name="share" /></button></div>
              <div className="ub-ctrl-group"><button type="button" className="ub-ctrl"><Glyph name="soundboard" /></button></div>
            </div>
          </div>
      )}
      <div className="ub-main">
        <div className="ub-user">
          <div className="ub-avatar-wrap">
            <Avatar name={t("you")} size={32} />
            <span className="ub-status-dot ub-dot-online" />
          </div>
        </div>
        <div className="ub-ctrl-group">
          <button type="button" className={`ub-ctrl${inVoice ? " active" : ""}`}><MediaToggleIcon kind="mic" off={inVoice} /></button>
          <Chevron className="ub-chevron" />
        </div>
        <div className="ub-ctrl-group">
          <button type="button" className="ub-ctrl"><MediaToggleIcon kind="headphones" off={false} /></button>
          <Chevron className="ub-chevron" />
        </div>
        <button type="button" className="ub-ctrl ub-settings" data-spot="settings"><Glyph name="gear" /></button>
      </div>
    </div>
  );
}
