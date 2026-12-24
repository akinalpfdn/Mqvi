import { useTranslation } from "react-i18next";
import { phoneSettingsIcons } from "../../settings/phoneSettingsIcons";
import { SETTINGS_TAB_LABEL_KEYS } from "../../settings/settingsTabs";
import Avatar from "../../shared/Avatar";
import AudioButtons from "../AudioButtons";
import Glyph from "../Glyph";

const GROUPS = [
  { heading: "userSettings", tabs: ["security", "blocked-users"] },
  { heading: "appPreferences", tabs: ["appearance", "voice"] },
  { heading: "supportHeading", tabs: ["help", "feedback"] },
] as const;

/** The list under the settings tab. */
export default function PhoneSettings() {
  const { t } = useTranslation("settings");
  const { t: welcome } = useTranslation("welcome");
  return (
    <div className="phone-settings-list">
      <div className="user-bar">
        <div className="ub-main">
          <div className="ub-user">
            <div className="ub-avatar-wrap">
              <Avatar name={welcome("you")} size={48} isCircle /><span className="ub-status-dot ub-dot-online" />
            </div>
          </div>
          <button type="button" className="phone-pref-profile">
            <strong>{welcome("you")}</strong><span>@{welcome("username")}</span>
          </button>
          <button type="button" className="ub-ctrl ub-settings"><Glyph name="gear" /></button>
        </div>
        <div className="phone-pref-audio"><AudioButtons isMuted={false} /></div>
      </div>
      {GROUPS.map(({ heading, tabs }) => [
        <h2 key={heading}>{t(heading)}</h2>,
        ...tabs.map((tab) => (
          <button type="button" className="phone-pref" key={tab} data-spot={`phone-${tab}`}>
            <Icon name={tab} /><span>{t(SETTINGS_TAB_LABEL_KEYS[tab])}</span>
          </button>
        )),
      ])}
      <button type="button" className="phone-pref phone-pref-logout"><Icon name="logOut" /><span>{t("logOut")}</span></button>
    </div>
  );
}

function Icon({ name }: { name: keyof typeof phoneSettingsIcons }) {
  return <svg viewBox="0 0 24 24"><path d={phoneSettingsIcons[name]} /></svg>;
}
