import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import Avatar from "../../shared/Avatar";
import { IconMicMuted, IconSpeaker } from "../../shared/Icons";
import Glyph from "../Glyph";
import type { Story } from "../useStory";

const TEXT_CHANNELS = ["general", "design", "games"] as const;

export default function ServerTree({ story }: { story: Story }) {
  const { frame, before } = story;
  const { t } = useTranslation("welcome");
  const people = useRef<HTMLDivElement>(null);

  // In a low window the list ends above the room's people. Joining brings them into sight.
  useEffect(() => {
    const list = people.current?.closest(".ch-tree");
    if (frame.inVoice && list) list.scrollTop = list.scrollHeight;
  }, [frame.inVoice]);

  return (
    <div className="ch-tree-section">
      <div className="ch-tree-section-body">
        <button type="button" className="ch-tree-item sidebar-add-action">
          <span className="ch-tree-icon">+</span><span className="ch-tree-label">{t("servers:addServer")}</span>
        </button>
        <button type="button" className="ch-tree-item ch-tree-add-server">
          <span className="ch-tree-icon"><Glyph name="compass" size={16} /></span><span className="ch-tree-label">{t("servers:discover")}</span>
        </button>
        <div className="ch-tree-server-group">
          <div className="ch-tree-server-header-row">
            <button type="button" className="ch-tree-server-header active">
              <span className="ch-tree-chevron expanded">❯</span>
              <span className="ch-tree-server-icon-fallback">{t("server").charAt(0)}</span>
              <span className="ch-tree-server-title"><span className="ch-tree-server-name">{t("server")}</span></span>
            </button>
          </div>
          <Category name={t("textChannels")} />
          {TEXT_CHANNELS.map((channel) => (
            <button type="button" className="ch-tree-item" key={channel}>
              <span className="ch-tree-icon">#</span><span className="ch-tree-label">{t(`channels.${channel}`)}</span>
            </button>
          ))}
          <Category name={t("voiceChannels")} />
          <button type="button" className={`ch-tree-item voice${frame.inVoice ? " active" : ""}`} data-spot="voice-channel">
            <span className="ch-tree-icon"><IconSpeaker width={15} height={15} /></span>
            <span className="ch-tree-label">{t("channels.voice")}</span>
          </button>
          <div className="ch-tree-voice-users" ref={people}>
            <div className="ch-tree-voice-user speaking">
              <Avatar name={t("friend")} size={22} />
              <span className="ch-tree-vu-name">{t("friend")}</span>
              {frame.isSharing && (
                <span className="ch-tree-vu-icons">
                  <button type="button" className={`ch-tree-vu-icon ch-tree-vu-stream${frame.isWatching ? " watching" : ""}`} data-go="watch">
                    <Glyph name="watch" size={15} />
                  </button>
                </span>
              )}
            </div>
            {frame.inVoice && (
              <div className="ch-tree-voice-user" data-fresh={before.inVoice ? undefined : "rise"}>
                <Avatar name={t("you")} size={22} />
                <span className="ch-tree-vu-name">{t("you")}</span>
                <span className="ch-tree-vu-icons"><IconMicMuted className="ch-tree-vu-icon ch-tree-vu-mute" /></span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Category({ name }: { name: string }) {
  return (
    <div className="ch-tree-category">
      <div className="ch-tree-cat-row">
        <button type="button" className="ch-tree-cat-header">
          <span className="ch-tree-chevron expanded">❯</span>
          <span className="ch-tree-category-name">{name}</span>
        </button>
      </div>
    </div>
  );
}
