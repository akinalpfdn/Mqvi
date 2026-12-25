import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { applySwatches, DARK_THEMES, LIGHT_THEMES, THEMES, type ThemeId } from "../../styles/themes";
import "../settings/CustomThemeEditor.css";

const GROUPS = [{ label: "themeGroupDark", ids: DARK_THEMES }, { label: "themeGroupLight", ids: LIGHT_THEMES }];

/** `themes` is the heading the story scrolls to. The phone app has no switch for the blur. */
type Props = { theme: ThemeId; themes: RefObject<HTMLHeadingElement | null>; isPhone?: boolean };

/** The app's appearance settings: the wallpaper and the themes. */
export default function Appearance({ theme, themes, isPhone }: Props) {
  const { t } = useTranslation("settings");
  return (
    <div>
      {!isPhone && (
        <>
          <h2 className="settings-section-title">{t("blurTitle")}</h2>
          <p className="theme-section-desc">{t("blurDescription")}</p>
          <Toggle label={t("blurTitle")} />
        </>
      )}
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
