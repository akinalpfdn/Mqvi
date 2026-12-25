import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import DeliveryMark from "../../chat/DeliveryMark";
import { sidebarRoots } from "../../layout/sidebarNavigation";
import Avatar from "../../shared/Avatar";
import { useChats } from "../chatsContext";
import Glyph from "../Glyph";
import InfoAvatar from "../InfoAvatar";
import { INFO_IDS, type InfoId } from "../infoChats";
import { LINES, type PhoneScreen } from "../story";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";
import PhoneSettings from "./PhoneSettings";

/** How many minutes ago the last messages of Mqvi's own conversations came. */
const AGO: Record<InfoId, number> = { why: 24, features: 41, selfHost: 97, releases: 163 };
const TABS = [...sidebarRoots.map(({ id, path }) => ({ id, path })), {
  id: "settings", path: "M3 7h4m6 0h8M3 17h8m6 0h4M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM17 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
}] as const;

const tabOf = (screen: PhoneScreen): (typeof TABS)[number]["id"] =>
  screen === "servers" || screen === "server" || screen === "room" ? "servers"
    : screen === "settings" || screen === "appearance" ? "settings" : "chats";

type Props = { story: Story; isCovered: boolean; motion?: Motion };

/** The phone's own first screen: conversations and servers, with the tabs under them. */
export default function PhoneHome({ story, isCovered, motion }: Props) {
  const { t, i18n } = useTranslation("welcome");
  const labels = { chats: t("common:mobileChats"), servers: t("servers:servers"), friends: t("common:friends"), settings: t("common:settings") };
  const { frame, before } = story;
  const tab = tabOf(frame.phone);
  const tabBefore = tabOf(before.phone);
  // Every trip starts or ends at the conversations, so the other tab is always their neighbour.
  const position = Number(tab !== "chats");
  const from = Number(tabBefore !== "chats");
  const neighbour = tab === "chats" ? tabBefore : tab;
  const last = frame.lines.at(-1);
  const chats = useChats();
  const isUnread = (last?.id === "arrived" || last?.id === "joinUs") && before.phone !== "conversation" && frame.phone !== "conversation"
    && !chats?.isFriendRead;
  const unread = Number(isUnread) + INFO_IDS.filter((id) => !chats?.seen.has(id)).length;
  const [opened] = useState(() => Date.now());
  const clock = new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="phone-home" inert data-covered={isCovered} data-fresh={motion}>
      <div className="phone-pager">
        <div className="phone-track welcome-track" data-fresh={position !== from ? "track" : undefined}
          style={{ "--page": position, "--page-from": from } as CSSProperties}>
          <div className="phone-content">
            <header className="phone-header panel-tab-bar mobile">
              <h1 className="panel-tab-title"><span className="panel-tab-title-label">{labels.chats}</span></h1>
              <button type="button" className="panel-tab-nav-btn"><Glyph name="newChat" size={22} /></button>
            </header>
            <Search label={t("dm:searchChats")} />
            <div className="ch-tree inbox-list">
              <div className="inbox-row" data-unread={isUnread} data-spot="phone-friend" data-go={chats ? "story" : undefined}>
                <Friend name={t("friend")} />
                <button type="button" className="inbox-cell">
                  <span className="inbox-line"><strong>{t("friend")}</strong><time>{clock.format(opened)}</time></span>
                  <span className="inbox-line">
                    {last && LINES[last.id] === "you" && !frame.isFriendTyping && <DeliveryMark state="delivered" />}
                    <span className="inbox-preview">
                      {frame.isFriendTyping ? t("chat:typing", { user: t("friend") }) : last ? t(`lines.${last.id}`) : "\u00a0"}
                    </span>
                    {isUnread && <span className="ch-tree-badge">1</span>}
                  </span>
                </button>
              </div>
              {INFO_IDS.map((id) => (
                <div className="inbox-row" data-unread={!chats?.seen.has(id)} data-go={chats ? id : undefined} key={id}>
                  <InfoAvatar size={48} />
                  <button type="button" className="inbox-cell">
                    <span className="inbox-line"><strong>{t(`info.${id}.title`)}</strong><time>{clock.format(opened - AGO[id] * 60_000)}</time></span>
                    <span className="inbox-line">
                      <span className="inbox-preview">{t(`info.${id}.preview`)}</span>
                      {!chats?.seen.has(id) && <span className="ch-tree-badge">1</span>}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="phone-content welcome-second-page">
            {neighbour === "settings" ? (
              <>
                <header className="phone-header panel-tab-bar mobile">
                  <h1 className="panel-tab-title"><span className="panel-tab-title-label">{labels.settings}</span></h1>
                </header>
                <PhoneSettings />
              </>
            ) : <div className="phone-server-list">
              <header className="phone-header panel-tab-bar mobile">
                <h1 className="panel-tab-title"><span className="panel-tab-title-label">{labels.servers}</span></h1>
                <button type="button" className="panel-tab-nav-btn"><Glyph name="plus" size={24} /></button>
              </header>
              <Search label={t("discovery:searchPlaceholder")} />
              <div className="ch-tree inbox-list">
                <div className="server-sort-row">
                  <button type="button" className="inbox-row phone-server-row" data-spot="phone-server">
                    <span className="ch-tree-server-icon-fallback phone-server-icon">{t("server").charAt(0)}</span>
                    <span className="inbox-cell">
                      <span className="phone-server-info">
                        <span className="inbox-line"><strong>{t("server")}</strong></span>
                        <span className="inbox-preview">{t("servers:memberCount", { count: 5 })}</span>
                      </span>
                    </span>
                  </button>
                </div>
                <button type="button" className="inbox-requests"><Glyph name="compass" size={22} />{t("servers:discover")}</button>
              </div>
            </div>}
          </div>
        </div>
      </div>
      <nav className="phone-nav">
        <span className="phone-nav-indicator" style={{ "--nav-position": `${TABS.findIndex(({ id }) => id === tab) * 100}%` } as CSSProperties}>
          <span className="phone-nav-pill" />
        </span>
        {TABS.map(({ id, path }) => (
          <button type="button" key={id} aria-current={id === tab ? "page" : undefined} data-spot={`phone-${id}`}>
            <span className="phone-nav-icon">
              <svg width="23" height="23" viewBox="0 0 24 24" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
              {id === "chats" && unread > 0 && <b className="ch-tree-badge">{unread}</b>}
            </span>
            {labels[id]}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Search({ label }: { label: string }) {
  return (
    <label className="inbox-search">
      <svg width="18" height="18" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></svg>
      <input type="search" readOnly placeholder={label} />
    </label>
  );
}

function Friend({ name }: { name: string }) {
  return (
    <span className="user-avatar-btn friend-avatar">
      <Avatar name={name} size={48} />
      <span className="member-status status-on" />
    </span>
  );
}
