/** AppearanceSettings — Theme selection grid with color swatch previews. */

import { useSettingsDraft } from "./phoneSettingsNavigation";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settingsStore";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { uploadWallpaper, deleteWallpaper } from "../../api/profile";
import { resolveAssetUrl } from "../../utils/constants";
import { clearWallpaperCache } from "../../utils/wallpaperCache";
import { DARK_THEMES, LIGHT_THEMES, THEMES, applySwatches } from "../../styles/themes";
import { isElectron, isCapacitor, MAX_AVATAR_UPLOAD_SIZE } from "../../utils/constants";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";

const themeGroups = [
  { label: "themeGroupDark", ids: DARK_THEMES },
  { label: "themeGroupLight", ids: LIGHT_THEMES },
] as const;

function AppearanceSettings() {
  const { t } = useTranslation("settings");
  const themeId = useSettingsStore((s) => s.themeId);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const blurEnabled = useSettingsStore((s) => s.blurEnabled);
  const setBlurEnabled = useSettingsStore((s) => s.setBlurEnabled);
  const wallpaperEnabled = useSettingsStore((s) => s.wallpaperEnabled);
  const setWallpaperEnabled = useSettingsStore((s) => s.setWallpaperEnabled);
  const transparentBackground = useSettingsStore((s) => s.transparentBackground);
  const setTransparentBackground = useSettingsStore((s) => s.setTransparentBackground);
  const setPendingWallpaperPreviewUrl = useSettingsStore((s) => s.setPendingWallpaperPreviewUrl);
  const user = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const addToast = useToastStore((s) => s.addToast);

  // Track initial value to detect change — restart needed in either direction
  const [initialTransparent] = useState(transparentBackground);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const notifyRejected = useFileRejectionNotice();
  const [isUploading, setIsUploading] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  useSettingsDraft(!!pendingFile, isUploading);
  useEffect(() => () => {
    if (!pendingPreviewUrl) return;
    URL.revokeObjectURL(pendingPreviewUrl);
    if (useSettingsStore.getState().pendingWallpaperPreviewUrl === pendingPreviewUrl) {
      setPendingWallpaperPreviewUrl(null);
    }
  }, [pendingPreviewUrl, setPendingWallpaperPreviewUrl]);

  function handleWallpaperSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.size > MAX_AVATAR_UPLOAD_SIZE) {
      notifyRejected([file], { reason: "size", maxBytes: MAX_AVATAR_UPLOAD_SIZE });
      return;
    }

    const blobUrl = URL.createObjectURL(file);
    setPendingFile(file);
    setPendingPreviewUrl(blobUrl);
    setPendingWallpaperPreviewUrl(blobUrl);
  }

  function handleCancelPending() {
    setPendingFile(null);
    setPendingPreviewUrl(null);
    setPendingWallpaperPreviewUrl(null);
  }

  async function handleSavePending() {
    if (!pendingFile) return;

    setIsUploading(true);
    try {
      const res = await uploadWallpaper(pendingFile);
      if (!res.success || !res.data) {
        addToast("error", t("wallpaperUploadError"));
        return;
      }
      await clearWallpaperCache();
      if (useAuthStore.getState().user?.id !== user?.id) return;
      updateUser({ wallpaper_url: res.data.wallpaper_url });
      handleCancelPending();
      addToast("success", t("wallpaperUpdated"));
    } catch {
      addToast("error", t("wallpaperUploadError"));
    } finally {
      setIsUploading(false);
    }
  }

  async function handleRemoveWallpaper() {
    const res = await deleteWallpaper();
    if (res.success) {
      await clearWallpaperCache();
      updateUser({ wallpaper_url: null });
      addToast("success", t("wallpaperRemoved"));
    } else {
      addToast("error", t("wallpaperRemoveError"));
    }
  }

  const legacy = !themeGroups.some(({ ids }) => ids.some((id) => id === themeId));

  return (
    <div>
      {/* Blur is force-disabled on mobile (too costly on mobile GPUs), so the toggle is hidden there. */}
      {!isCapacitor() && (
        <>
          <h2 className="settings-section-title">{t("blurTitle")}</h2>
          <p className="theme-section-desc">{t("blurDescription")}</p>
          <label className="settings-toggle-row">
            <span>{t("blurTitle")}</span>
            <button
              className={`ub-switch${blurEnabled ? " active" : ""}`}
              onClick={() => setBlurEnabled(!blurEnabled)}
              role="switch"
              aria-checked={blurEnabled}
              type="button"
            >
              <span className="ub-switch-thumb" />
            </button>
          </label>
        </>
      )}

      {isElectron() && (
        <>
          <h2 className="settings-section-title" style={{ marginTop: 24 }}>{t("transparentTitle")}</h2>
          <p className="theme-section-desc">{t("transparentDescription")}</p>
          <label className="settings-toggle-row">
            <span>{t("transparentEnable")}</span>
            <button
              className={`ub-switch${transparentBackground ? " active" : ""}`}
              onClick={() => setTransparentBackground(!transparentBackground)}
              role="switch"
              aria-checked={transparentBackground}
              type="button"
            >
              <span className="ub-switch-thumb" />
            </button>
          </label>
          {transparentBackground !== initialTransparent && (
            <p className="theme-section-desc theme-section-warning">{t("transparentRestart")}</p>
          )}
        </>
      )}

      <h2 className="settings-section-title" style={{ marginTop: 24 }}>{t("wallpaperTitle")}</h2>
      <p className="theme-section-desc">{t("wallpaperDescription")}</p>
      <label className="settings-toggle-row">
        <span>{t("wallpaperEnable")}</span>
        <button
          className={`ub-switch${wallpaperEnabled ? " active" : ""}`}
          onClick={() => setWallpaperEnabled(!wallpaperEnabled)}
          role="switch"
          aria-checked={wallpaperEnabled}
          type="button"
        >
          <span className="ub-switch-thumb" />
        </button>
      </label>
      <div className="wallpaper-row">
        {pendingPreviewUrl ? (
          <img src={pendingPreviewUrl} alt="" className="wallpaper-preview" />
        ) : user?.wallpaper_url ? (
          <img src={resolveAssetUrl(user.wallpaper_url)} alt="" className="wallpaper-preview" />
        ) : null}
        <div className="wallpaper-actions">
          {pendingFile ? (
            <>
              <button
                type="button"
                className="settings-btn"
                onClick={handleSavePending}
                disabled={isUploading}
              >
                {isUploading ? t("loading") : t("saveChanges")}
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-secondary"
                onClick={handleCancelPending}
                disabled={isUploading}
              >
                {t("cancel", { ns: "common" })}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="settings-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                {user?.wallpaper_url ? t("wallpaperChange") : t("wallpaperChoose")}
              </button>
              {user?.wallpaper_url && (
                <button
                  type="button"
                  className="settings-btn settings-btn-danger"
                  onClick={handleRemoveWallpaper}
                >
                  {t("wallpaperRemove")}
                </button>
              )}
            </>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={handleWallpaperSelect}
        />
      </div>

      <h2 className="settings-section-title" style={{ marginTop: 24 }}>{t("themeTitle")}</h2>
      <p className="theme-section-desc">{t("themeDescription")}</p>

      {legacy && <p className="theme-section-desc">{t("themeLegacy", { name: t(THEMES[themeId].nameKey) })}</p>}
      {themeGroups.map(({ label, ids }) => (
        <section key={label} aria-labelledby={label}>
          <h3 id={label} className="theme-group-title">{t(label)}</h3>
          <div className="theme-grid">
            {ids.map((id) => {
              const theme = THEMES[id];
              const isActive = id === themeId;
              return (
                <button
                  key={id}
                  className={`theme-card${isActive ? " theme-card-active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => setTheme(id)}
                  type="button"
                >
                  <span className="theme-swatches" aria-hidden="true" ref={(node) => applySwatches(node, theme)}>
                    {theme.swatches.map((_, i) => <span key={i} className="theme-swatch" />)}
                  </span>
                  <span className="theme-card-name">{t(theme.nameKey)}</span>
                  <span className="theme-card-desc">{t(theme.descKey)}</span>
                  {isActive && <span className="theme-card-check" aria-hidden="true">&#10003;</span>}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export default AppearanceSettings;
