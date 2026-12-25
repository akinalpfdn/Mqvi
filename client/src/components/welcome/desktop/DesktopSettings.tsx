import { useTranslation } from "react-i18next";
import AppVersion from "../../shared/AppVersion";
import Avatar from "../../shared/Avatar";
import Appearance from "../Appearance";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";
import { useThemesScroll } from "../useThemesScroll";

const PAGES = ["profile", "appearance", "voiceSettings", "security", "blockedUsers", "feedback", "help"];

type Props = { story: Story; motion?: Motion };

export default function DesktopSettings({ story, motion }: Props) {
  const { t } = useTranslation("settings");
  const { frame, before, head } = story;
  const { theme } = frame;
  // While it closes it still shows what it showed.
  const { settings: page, atThemes } = frame.settings ? frame : before;
  const { content, themes } = useThemesScroll(head, atThemes, atThemes && !before.atThemes, page);

  return (
    <div className="settings-overlay" data-fresh={motion}>
      <nav className="settings-nav">
        <h3 className="settings-nav-label">{t("userSettings")}</h3>
        {PAGES.map((id) => (
          <button type="button" key={id} data-spot={id} className={`settings-nav-item${id === page ? " active" : ""}`}>
            <span className="settings-nav-item-label">{t(id)}</span>
          </button>
        ))}
        <div className="settings-nav-divider settings-nav-divider-push" />
        <button type="button" className="settings-nav-item settings-nav-logout">{t("logOut")}</button>
        <AppVersion />
      </nav>
      <div className="settings-panel">
        <button type="button" className="settings-close" data-spot="close-settings">✕</button>
        <div className="settings-content" ref={content}>
          {page === "profile" ? <Profile /> : <Appearance theme={theme} themes={themes} />}
        </div>
      </div>
    </div>
  );
}

function Profile() {
  const { t } = useTranslation("settings");
  const { t: welcome } = useTranslation("welcome");
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{t("profile")}</h2>
      <div className="settings-field"><Avatar name={welcome("you")} size={80} /></div>
      <div className="settings-field">
        <span className="settings-label">{t("username")}</span>
        <input className="settings-input" readOnly value={welcome("username")} />
        <span className="settings-field-hint">{t("usernameHint")}</span>
      </div>
      <div className="settings-field">
        <span className="settings-label">{t("displayName")}</span>
        <input className="settings-input" readOnly value={welcome("you")} />
      </div>
    </div>
  );
}
