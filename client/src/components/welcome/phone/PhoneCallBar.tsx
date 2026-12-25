import { useTranslation } from "react-i18next";
import MediaToggleIcon from "../../voice/controls/MediaToggleIcon";
import Glyph from "../Glyph";

/** The call that goes on while its screen is not shown. */
export default function PhoneCallBar() {
  const { t } = useTranslation("welcome");
  return (
    <div className="ongoing-call-bar" inert>
      <button type="button" className="ocb-btn ocb-mute muted"><MediaToggleIcon kind="mic" off size={22} /></button>
      <button type="button" className="ocb-return" data-go="phone-channel">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
          <path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.6a1 1 0 0 1-.25 1z" />
        </svg>
        <span className="ocb-info">
          <span className="ocb-name">{t("channels.voice")}</span>
          <span className="ocb-status">{t("voice:connected")}</span>
        </span>
      </button>
      <button type="button" className="ocb-btn ocb-hangup"><Glyph name="hangUp" size={22} /></button>
    </div>
  );
}
