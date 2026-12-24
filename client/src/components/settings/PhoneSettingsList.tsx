import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsBadgeStore } from "../../stores/settingsBadgeStore";
import type { SettingsTab } from "../../stores/settingsStore";
import { isNativeApp } from "../../utils/constants";
import { SETTINGS_TAB_LABEL_KEYS } from "./settingsTabs";
import { serverTabs, usePhoneSettingsAccess } from "./phoneSettingsAccess";
import "./PhoneSettings.css";

const paths = {
  profile: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  security: "M12 3 4 6v6c0 4 4 8 8 10 4-2 8-6 8-10V6ZM9 12l2 2 4-4",
  encryption: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
  "blocked-users": "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM6 6l12 12",
  appearance: "M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10ZM18 3v5m-2.5-2.5h5",
  voice: "M4 14v-3a8 8 0 1 1 16 0v3M4 13h4v7H6a2 2 0 0 1-2-2Zm16 0h-4v7h2a2 2 0 0 0 2-2Z",
  connections: "M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2m2 6a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2",
  feedback: "M4 4h16v13H9l-5 4V4Zm4 5h8m-8 4h5",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 4 3q-1 .5-1 2m0 3v.1",
  logOut: "M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5",
  server: "M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5",
  platform: "M3 4h18v16H3ZM3 10h18M9 10v10",
  general: "M3 5h18v12H3ZM12 17v4m-4 0h8",
};

const platformTabs: SettingsTab[] = ["platform", "platform-servers", "platform-users", "platform-reports",
  "platform-server-reports", "platform-feedback", "platform-logs"];

function icon(name: keyof typeof paths) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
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
      {tab in paths && !tab.startsWith("platform") && icon(tab as keyof typeof paths)}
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
