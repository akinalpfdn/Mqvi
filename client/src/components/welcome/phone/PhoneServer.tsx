import { useTranslation } from "react-i18next";
import Avatar from "../../shared/Avatar";
import { IconMembers, IconMicMuted, IconSpeaker } from "../../shared/Icons";
import Glyph from "../Glyph";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";

const TEXT_CHANNELS = ["general", "design", "games"] as const;

export default function PhoneServer({ story, motion }: { story: Story; motion?: Motion }) {
  const { frame } = story;
  const { t } = useTranslation("welcome");
  const joined = frame.phone === "room" || frame.roomLines.length > 0;
  return (
    <div className="phone-page" inert data-covered={frame.phone === "room" && !motion} data-fresh={motion}>
      <header className="phone-header panel-tab-bar mobile">
        <button type="button" className="panel-tab-nav-btn" data-spot="phone-server-back"><Glyph name="back" size={24} /></button>
        <div className="panel-tab-title phone-server-detail">
          <span className="ch-tree-server-icon-fallback phone-server-icon">{t("server").charAt(0)}</span>
          <span className="panel-tab-title-label">{t("server")}</span>
        </div>
        <div className="panel-tab-actions">
          <button type="button"><IconMembers width={20} height={20} /></button>
          <button type="button"><Glyph name="more" /></button>
        </div>
      </header>
      <div className="ch-tree phone-channels">
        <label className="inbox-search">
          <svg width="18" height="18" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></svg>
          <input type="search" readOnly placeholder={t("channels:searchChannels")} />
        </label>
        <Heading name={t("textChannels")} />
        {TEXT_CHANNELS.map((channel) => (
          <div className="phone-channel-line" key={channel}>
            <button type="button" className="ch-tree-item">
              <span className="ch-tree-icon">#</span><span className="ch-tree-label">{t(`channels.${channel}`)}</span>
            </button>
          </div>
        ))}
        <Heading name={t("voiceChannels")} />
        <div className="phone-channel-line">
          <button type="button" className={`ch-tree-item voice${joined ? " active" : ""}`} data-spot="phone-channel">
            <span className="ch-tree-icon"><IconSpeaker /></span>
            <span className="ch-tree-label">{t("channels.voice")}</span>
          </button>
          <span className="phone-voice-count"><IconMembers width={16} height={16} />{joined ? 2 : 1}</span>
        </div>
        <div className="ch-tree-voice-users">
          <div className="ch-tree-voice-user speaking">
            <Avatar name={t("friend")} size={28} /><span className="ch-tree-vu-name">{t("friend")}</span>
            <span className="ch-tree-vu-icons">
              <button type="button" className="ch-tree-vu-icon ch-tree-vu-stream" data-go="phone-watch"><Glyph name="watch" /></button>
            </span>
          </div>
          {joined && (
            <div className="ch-tree-voice-user">
              <Avatar name={t("you")} size={28} /><span className="ch-tree-vu-name">{t("you")}</span>
              <span className="ch-tree-vu-icons"><IconMicMuted className="ch-tree-vu-icon ch-tree-vu-mute" /></span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Heading({ name }: { name: string }) {
  return (
    <div className="ch-tree-category">
      <div className="ch-tree-cat-row">
        <button type="button" className="ch-tree-cat-header">
          <span className="ch-tree-chevron expanded">❯</span><span className="ch-tree-category-name">{name}</span>
        </button>
      </div>
    </div>
  );
}
