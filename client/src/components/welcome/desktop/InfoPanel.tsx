import { useTranslation } from "react-i18next";
import { useChats } from "../chatsContext";
import Glyph from "../Glyph";
import InfoChat from "../InfoChat";
import type { InfoId } from "../infoChats";

/** One of Mqvi's own conversations, opened in a tab beside the friend's. */
export default function InfoPanel({ id }: { id: InfoId }) {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  return (
    <div className="split-container">
      <div className="split-slot welcome-first">
        <div className="panel-host split-pane">
          <div className="panel-tab-bar active-panel">
            <div className="panel-tabs" data-real>
              <button type="button" className="panel-tab" onClick={() => chats?.go("story")}>
                <Glyph name="message" size={13} className="tab-icon" /><span className="tab-label">{t("friend")}</span>
              </button>
              <div className="panel-tab active">
                <Glyph name="message" size={13} className="tab-icon" /><span className="tab-label">{t(`info.${id}.title`)}</span>
                <button type="button" className="panel-tab-close" aria-label={t("demo.stay")} onClick={() => chats?.go("story")}>✕</button>
              </div>
            </div>
          </div>
          <InfoChat id={id} />
        </div>
      </div>
    </div>
  );
}
