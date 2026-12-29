/** Full-screen settings overlay. Layout: left SettingsNav + right content area. */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settingsStore";
import PhoneSettingsPage from "./PhoneSettingsPage";
import { useIsMobile, useIsTouch } from "../../hooks/useMediaQuery";
import { useBackHandler } from "../../hooks/useBackHandler";
import { SETTINGS_TAB_LABEL_KEYS } from "./settingsTabs";
import SettingsNav from "./SettingsNav";
import { useSettingsMotion } from "./useSettingsMotion";
import RoleSettings from "./RoleSettings";
import ProfileSettings from "./ProfileSettings";
import AppearanceSettings from "./AppearanceSettings";
import ServerGeneralSettings from "./ServerGeneralSettings";
import InviteSettings from "./InviteSettings";
import VoiceSettings from "./VoiceSettings";
import ChannelSettings from "./ChannelSettings";
import MembersSettings from "./MembersSettings";
import JoinRequestsSettings from "./JoinRequestsSettings";
import SecuritySettings from "./SecuritySettings";
import PlatformSettings from "./PlatformSettings";
import AdminServerList from "./AdminServerList";
import AdminUserList from "./AdminUserList";
import AdminReportList from "./AdminReportList";
import AdminServerReportList from "./AdminServerReportList";
import AdminRemovedStickers from "./AdminRemovedStickers";
import AdminLogsPanel from "./AdminLogsPanel";
import EncryptionSettings from "./EncryptionSettings";
import GeneralSettings from "./GeneralSettings";
import FeedbackSettings from "./FeedbackSettings";
import BlockedUsersSettings from "./BlockedUsersSettings";
import AdminFeedbackList from "./AdminFeedbackList";
import HelpCenter from "../shared/HelpCenter";
import GuideRestore from "../guide/GuideRestore";
import VoiceTourReplay from "../guide/VoiceTourReplay";

function SettingsModal() {
  const { t } = useTranslation("settings");
  const { t: tCommon } = useTranslation("common");
  const isOpen = useSettingsStore((s) => s.isOpen);
  const activeTab = useSettingsStore((s) => s.activeTab);
  const closeSettings = useSettingsStore((s) => s.closeSettings);
  const openedAtTab = useSettingsStore((s) => s.openedAtTab);
  const isMobile = useIsMobile();
  const touch = useIsTouch();
  const phone = isMobile && touch;
  const { overlay, requestClose } = useSettingsMotion(isOpen && !isMobile && !openedAtTab, closeSettings);
  const [navOpen, setNavOpen] = useState(false);

  // On mobile the nav is a drawer, so opening settings to browse would otherwise drop the
  // user straight into Profile with no sign there is anywhere else to go. Deep links
  // (voice, feedback, server settings) already name their section and skip it.
  //
  // Latched to the moment settings opens — recomputing on every render would re-open the
  // drawer over a section the user had already navigated to, on any viewport flip.
  // Decided while rendering, not in an effect: an effect runs after the first paint, so the phone
  // showed Profile full screen for a few frames and then slid the menu in over it.
  const [seenOpen, setSeenOpen] = useState(isOpen);
  if (isOpen !== seenOpen) {
    setSeenOpen(isOpen);
    setNavOpen(isOpen && isMobile && !openedAtTab);
  }

  // Android back: full-screen on mobile, so it must close the sheet — and the drawer first,
  // if that is what is on top. This component stays mounted while closed, hence the flag.
  useBackHandler(() => {
    if (navOpen) setNavOpen(false);
    else closeSettings();
  }, isOpen && !phone);

  // Close on ESC
  useEffect(() => {
    if (!isOpen || phone) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        requestClose();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, requestClose, phone]);

  // Body scroll lock
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  if (!isOpen) return null;
  if (phone) return (
    <PhoneSettingsPage tab={activeTab}>
      <SettingsContent activeTab={activeTab} />
    </PhoneSettingsPage>
  );

  function handleOverlayClick(e: React.MouseEvent<HTMLDivElement>) {
    if (e.target === e.currentTarget) {
      requestClose();
    }
  }

  return (
    <div ref={overlay} className="settings-overlay" onClick={handleOverlayClick}>
      {/* Mobile: dim backdrop behind the nav drawer */}
      {isMobile && navOpen && (
        <div className="settings-nav-backdrop" onClick={() => setNavOpen(false)} />
      )}

      {/* Nav — fixed sidebar on desktop, slide-in drawer on mobile */}
      <SettingsNav drawerOpen={navOpen} onNavigate={() => setNavOpen(false)} />

      {/* Content area — close button anchored to the panel's top-right corner */}
      <div className="settings-panel" inert={isMobile && navOpen}>
        {/* Mobile is a full-screen sheet, so it gets a real toolbar instead of the two
            buttons floating over the content. */}
        {isMobile ? (
          <div className="settings-topbar">
            <button
              className="settings-topbar-btn"
              onClick={() => setNavOpen(true)}
              data-tour="settings-menu"
              aria-label={t("title")}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <span className="settings-topbar-title">{t(SETTINGS_TAB_LABEL_KEYS[activeTab])}</span>
            <button
              className="settings-topbar-btn"
              onClick={closeSettings}
              aria-label={tCommon("close")}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        ) : (
          <button
            onClick={requestClose}
            className="settings-close"
            title={t("title") + " — ESC"}
          >
            ✕
          </button>
        )}
        <div className="settings-content">
          <SettingsContent activeTab={activeTab} />
        </div>
      </div>
    </div>
  );
}

/** Renders the active tab's component. */
function SettingsContent({ activeTab }: { activeTab: string }) {
  switch (activeTab) {
    case "profile":
      return <ProfileSettings />;

    case "roles":
      return <RoleSettings />;

    case "server-general":
      return <ServerGeneralSettings />;

    case "invites":
      return <InviteSettings />;

    case "voice":
      return <VoiceSettings />;

    case "channels":
      return <ChannelSettings />;

    case "appearance":
      return <AppearanceSettings />;

    case "general":
      return <GeneralSettings />;

    case "members":
      return <MembersSettings />;

    case "join-requests":
      return <JoinRequestsSettings />;

    case "security":
      return <SecuritySettings />;

    case "encryption":
      return <EncryptionSettings />;

    case "feedback":
      return <FeedbackSettings />;

    case "blocked-users":
      return <BlockedUsersSettings />;

    case "help":
      return (
        <div className="settings-section settings-help">
          <GuideRestore />
          <VoiceTourReplay />
          <HelpCenter view="tabs" />
        </div>
      );

    case "platform":
      return <PlatformSettings />;

    case "platform-servers":
      return <AdminServerList />;

    case "platform-users":
      return <AdminUserList />;

    case "platform-reports":
      return <AdminReportList />;

    case "platform-server-reports":
      return <AdminServerReportList />;

    case "platform-removed-stickers":
      return <AdminRemovedStickers />;

    case "platform-logs":
      return <AdminLogsPanel />;

    case "platform-feedback":
      return <AdminFeedbackList />;

    default:
      return null;
  }
}

export default SettingsModal;
