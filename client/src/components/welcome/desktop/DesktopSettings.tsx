import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { applySwatches, DARK_THEMES, LIGHT_THEMES, THEMES, type ThemeId } from "../../../styles/themes";
import Avatar from "../../shared/Avatar";
import "../../settings/CustomThemeEditor.css";
import { easeInOut, type Motion } from "../useEntrances";
import type { Story } from "../useStory";

const PAGES = ["profile", "appearance", "voiceSettings", "security", "blockedUsers", "feedback", "help"];
const GROUPS = [{ label: "themeGroupDark", ids: DARK_THEMES }, { label: "themeGroupLight", ids: LIGHT_THEMES }];

type Props = { story: Story; motion?: Motion };

export default function DesktopSettings({ story, motion }: Props) {
  const { t } = useTranslation("settings");
  const content = useRef<HTMLDivElement>(null);
  const themes = useRef<HTMLHeadingElement>(null);
  const { frame, before, head } = story;
  const { theme } = frame;
  // While it closes it still shows what it showed.
  const { settings: page, atThemes } = frame.settings ? frame : before;
  const isScrolling = atThemes && !before.atThemes;

  useLayoutEffect(() => {
    const scroll = () => {
      if (!content.current || !themes.current) return;
      const end = themes.current.offsetTop - content.current.offsetTop - 24;
      content.current.scrollTop = atThemes ? end * (isScrolling ? easeInOut(head.share) : 1) : 0;
    };
    scroll();
    return isScrolling ? head.subscribe(scroll) : undefined;
  }, [head, page, atThemes, isScrolling]);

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
        <p className="settings-nav-version">mqvi v3.0.0</p>
      </nav>
      <div className="settings-panel">
        <button type="button" className="settings-close" data-spot="close-settings">✕</button>
        <div className="settings-content" ref={content}>
          {page === "profile" ? <Profile /> : (
            <div>
              <h2 className="settings-section-title">{t("blurTitle")}</h2>
              <p className="theme-section-desc">{t("blurDescription")}</p>
              <Toggle label={t("blurTitle")} />
              <section className="wallpaper-settings">
                <h2 className="settings-section-title">{t("wallpaperTitle")}</h2>
                <p className="theme-section-desc">{t("wallpaperDescription")}</p>
                <Toggle label={t("wallpaperEnable")} />
                <div className="wallpaper-row">
                  <div className="wallpaper-preview"><div className="wallpaper-art" /></div>
                  <Slider label={t("wallpaperBlur")} value={0} />
                  <Slider label={t("wallpaperIntensity")} value={100} />
                  <div className="wallpaper-actions">
                    <button type="button" className="settings-btn settings-btn-secondary">{t("wallpaperChoose")}</button>
                  </div>
                </div>
              </section>
              <h2 className="settings-section-title welcome-theme-title" ref={themes}>{t("themeTitle")}</h2>
              <p className="theme-section-desc">{t("themeDescription")}</p>
              <div className="custom-theme-row">
                <button type="button" className="theme-card custom-theme-card">
                  <Swatches theme={theme} />
                  <span className="theme-card-name">{t("themeCustom")}</span>
                  <span className="theme-card-desc">{t("themeCustomCreate")}</span>
                  <span className="custom-theme-arrow">›</span>
                </button>
              </div>
              {GROUPS.map(({ label, ids }) => (
                <section key={label}>
                  <h3 className="theme-group-title">{t(label)}</h3>
                  <div className="theme-grid">
                    {ids.map((id) => (
                      <button type="button" key={id} data-spot={id === "obsidianRose" ? "new-theme" : undefined}
                        className={`theme-card${id === theme ? " theme-card-active" : ""}`}>
                        <Swatches theme={id} />
                        <span className="theme-card-name">{t(THEMES[id].nameKey)}</span>
                        <span className="theme-card-desc">{t(THEMES[id].descKey)}</span>
                        {id === theme && <span className="theme-card-check">✓</span>}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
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

function Toggle({ label }: { label: string }) {
  return (
    <div className="settings-toggle-row">
      <span>{label}</span>
      <button type="button" className="ub-switch active"><span className="ub-switch-thumb" /></button>
    </div>
  );
}

function Slider({ label, value }: { label: string; value: number }) {
  return (
    <label className="wallpaper-slider">
      <span>{label}</span><span>{value}%</span>
      <input type="range" min={0} max={100} value={value} readOnly />
    </label>
  );
}

function Swatches({ theme }: { theme: ThemeId }) {
  return (
    <span className="theme-swatches" ref={(node) => applySwatches(node, THEMES[theme])}>
      {THEMES[theme].swatches.map((colour) => <span key={colour} className="theme-swatch" />)}
    </span>
  );
}
