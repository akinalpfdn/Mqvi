import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsBadgeStore } from "../../stores/settingsBadgeStore";
import type { SettingsTab } from "../../stores/settingsStore";
import { isNativeApp } from "../../utils/constants";
import { SETTINGS_TAB_LABEL_KEYS } from "./settingsTabs";
import { serverTabs, usePhoneSettingsAccess } from "./phoneSettingsAccess";
import { phoneSettingsIcons } from "./phoneSettingsIcons";
import "./PhoneSettings.css";

const platformTabs: SettingsTab[] = ["platform", "platform-servers", "platform-users", "platform-reports",
  "platform-server-reports", "platform-removed-stickers", "platform-feedback", "platform-logs"];

function icon(name: keyof typeof phoneSettingsIcons) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={phoneSettingsIcons[name]} /></svg>;
}

export default function PhoneSettingsList({ account, select, connections, logout }: {
  account?: ReactNode; select: (tab: SettingsTab) => void; connections: () => void; logout: () => void;
}) {
  const { t } = useTranslation("settings");
  const { user, server, allowed } = usePhoneSettingsAccess();
  const reports = useSettingsBadgeStore((s) => s.hasNewReports);
  const feedback = useSettingsBadgeStore((s) => s.hasNewFeedback);
  const reply = useSettingsBadgeStore((s) => s.hasNewMyFeedbackReply);
  const management = serverTabs.filter(allowed);
  const dot = <span className="settings-nav-badge-dot" aria-hidden="true" />;
  function row(tab: SettingsTab) {
    const badge = (tab === "feedback" && reply) || (tab === "platform-feedback" && feedback) ||
      (tab === "platform-reports" && reports);
    return <button key={tab} className="phone-pref" onClick={() => select(tab)} data-tour={`settings-${tab}`}>
      {tab in phoneSettingsIcons && !tab.startsWith("platform") && icon(tab as keyof typeof phoneSettingsIcons)}
      <span>{t(SETTINGS_TAB_LABEL_KEYS[tab])}</span>{badge && dot}
    </button>;
  }
  return (
    <nav className="phone-settings-list" aria-label={t("title")}>
      {account ?? row("profile")}
      <h2>{t("userSettings")}</h2>
      {row("security")}{allowed("encryption") && row("encryption")}{row("blocked-users")}
      <h2>{t("appPreferences")}</h2>
      {row("appearance")}{row("voice")}
      {allowed("general") && row("general")}
      {isNativeApp() && <button className="phone-pref" onClick={connections}>{icon("connections")}<span>{t("connections")}</span></button>}
      {(management.length > 0 || allowed("platform")) && <h2>{t("management")}</h2>}
      {management.length > 0 && <details key={server?.id}>
        <summary className="phone-pref" data-tour={user && server?.owner_id === user.id ? "phone-management" : undefined}>{icon("server")}<span>{t("serverSettings")}<small>{server?.name}</small></span></summary>
        {management.map(row)}
      </details>}
      {allowed("platform") && <details>
        <summary className="phone-pref">{icon("platform")}<span>{t("platformSettings")}</span>{(reports || feedback) && dot}</summary>
        {platformTabs.map(row)}
      </details>}
      <h2>{t("supportHeading")}</h2>
      {row("help")}{row("feedback")}
      <button className="phone-pref phone-pref-logout" onClick={logout}>{icon("logOut")}<span>{t("logOut")}</span></button>
    </nav>
  );
}
