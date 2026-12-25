import { useTranslation } from "react-i18next";
import DMCallButtons from "../../dm/DMCallButtons";
import Avatar from "../../shared/Avatar";
import { useChats } from "../chatsContext";
import Composer from "../Composer";
import Conversation from "../Conversation";
import Glyph from "../Glyph";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";

export default function PhoneConversation({ story, motion }: { story: Story; motion?: Motion }) {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  return (
    <div className="phone-page" data-fresh={motion}>
      <header className="phone-header panel-tab-bar mobile" inert>
        <button type="button" className="panel-tab-nav-btn" data-spot="phone-leave" data-go={chats ? "list" : undefined}><Glyph name="back" size={24} /></button>
        <div className="panel-tab-title">
          <span className="user-avatar-btn friend-avatar">
            <Avatar name={t("friend")} size={32} /><span className="member-status status-on" />
          </span>
          <span className="panel-tab-title-label">{t("friend")}</span>
        </div>
        <div className="panel-tab-actions"><DMCallButtons iconSize={20} /><button type="button"><Glyph name="more" /></button></div>
      </header>
      <div className="chat-area">
        <Conversation isPhone story={story} list="lines" />
        <div inert><Composer isPhone story={story} /></div>
      </div>
    </div>
  );
}
