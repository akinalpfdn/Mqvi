import { useTranslation } from "react-i18next";
import MediaToggleIcon from "../voice/controls/MediaToggleIcon";
import Chevron from "./Chevron";
import Glyph from "./Glyph";

type Props = { isPhone?: boolean; isFloating?: boolean; isHidden?: boolean; hasUnread?: boolean };

/** The call controls of a voice room. The visitor joined without a microphone. */
export default function VoiceBar({ isPhone, isFloating, isHidden, hasUnread }: Props) {
  const { t } = useTranslation("voice");
  return (
    <div className={`vcb${isFloating ? " vcb-floating" : ""}${isHidden ? " vcb-hidden" : ""}`} aria-label={t("voiceControls")}>
      <div className="vcb-inner p2p-controls" data-desktop={!isPhone || undefined}>
        <div className="vcb-group">
          <button type="button" className="p2p-ctrl-btn active" aria-pressed="true"><MediaToggleIcon kind="mic" off /></button>
          {!isPhone && <Chevron className="vcb-chevron" />}
        </div>
        <div className="vcb-group">
          <button type="button" className="p2p-ctrl-btn"><MediaToggleIcon kind="headphones" off={false} /></button>
          {!isPhone && <Chevron className="vcb-chevron" />}
        </div>
        <button type="button" className="p2p-ctrl-btn"><MediaToggleIcon kind="camera" off /></button>
        <button type="button" className="p2p-ctrl-btn"><Glyph name="share" /></button>
        {!isPhone && <button type="button" className="p2p-ctrl-btn"><Glyph name="soundboard" /></button>}
        <button type="button" className="p2p-ctrl-btn voice-chat-alert" data-spot={isPhone && "phone-chat"}>
          <Glyph name="roomChat" />
          {hasUnread && <span className="ch-tree-badge voice-chat-badge">1</span>}
        </button>
        {isPhone && <button type="button" className="p2p-ctrl-btn"><Glyph name="more" /></button>}
        <button type="button" className="p2p-ctrl-btn end-call"><Glyph name="hangUp" /></button>
      </div>
    </div>
  );
}
