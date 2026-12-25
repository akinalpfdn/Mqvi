import { useTranslation } from "react-i18next";
import { useChats } from "../chatsContext";
import Glyph from "../Glyph";
import InfoAvatar from "../InfoAvatar";
import InfoChat from "../InfoChat";
import type { InfoId } from "../infoChats";

/** One of Mqvi's own conversations on the phone. */
export default function PhoneInfo({ id }: { id: InfoId }) {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  return (
    <div className="phone-page welcome-info-page">
      <header className="phone-header panel-tab-bar mobile" data-real>
        <button type="button" className="panel-tab-nav-btn" aria-label={t("landing:ss_back")} onClick={() => chats?.go("back")}><Glyph name="back" size={24} /></button>
        <div className="panel-tab-title">
          <InfoAvatar size={32} />
          <span className="panel-tab-title-label">{t(`info.${id}.title`)}</span>
        </div>
      </header>
      <InfoChat isPhone id={id} />
    </div>
  );
}
