import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { deleteWallpaper, uploadWallpaper } from "../../api/profile";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { useAuthStore } from "../../stores/authStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useToastStore } from "../../stores/toastStore";
import { themeScheme } from "../../styles/themes";
import { MAX_AVATAR_UPLOAD_SIZE, resolveAssetUrl } from "../../utils/constants";
import { blurWallpaper, DEFAULT_EFFECTS, wallpaperIntensity, type WallpaperEffects } from "../../utils/wallpaperBlur";
import { cacheUploadedWallpaper, clearWallpaperCache, resolveWallpaper } from "../../utils/wallpaperCache";
import { useSettingsDraft } from "./phoneSettingsNavigation";

function WallpaperSettings() {
  const { t } = useTranslation("settings");
  const enabled = useSettingsStore((s) => s.wallpaperEnabled);
  const setEnabled = useSettingsStore((s) => s.setWallpaperEnabled);
  const scheme = useSettingsStore((s) => themeScheme(s.themeId));
  const saved = useSettingsStore((s) => s.wallpaperEffects);
  const setPreview = useSettingsStore((s) => s.setPendingWallpaperPreviewUrl);
  const userId = useAuthStore((s) => s.user?.id);
  const path = useAuthStore((s) => s.user?.wallpaper_url);
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ file: File; url: string } | null>(null);
  const [draft, setDraft] = useState<WallpaperEffects>(saved);
  const [saving, setSaving] = useState(false);
  const changed = draft.blur !== saved.blur || draft.intensity !== saved.intensity;
  const dirty = !!pending || changed;
  const remote = path ? resolveAssetUrl(path) : null;
  const preview = pending?.url ?? remote;
  const intensity = wallpaperIntensity(draft, !!preview, scheme);
  useSettingsDraft(dirty, saving);

  useEffect(() => {
    if (!pending) return;
    setPreview(pending.url);
    return () => {
      if (useSettingsStore.getState().pendingWallpaperPreviewUrl === pending.url) setPreview(null);
      URL.revokeObjectURL(pending.url);
    };
  }, [pending, setPreview]);

  function selectFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || saving) return;
    if (file.size > MAX_AVATAR_UPLOAD_SIZE) {
      notifyRejected([file], { reason: "size", maxBytes: MAX_AVATAR_UPLOAD_SIZE });
      return;
    }
    setPending({ file, url: URL.createObjectURL(file) });
  }

  async function save() {
    if (!dirty || saving || !userId) return;
    const current = () => useAuthStore.getState().user?.id === userId;
    setSaving(true);
    let errorKey = "wallpaperEffectsError";
    try {
      if (pending) {
        // Prepare before uploading so a decode error cannot replace the original.
        const filtered = draft.blur ? await blurWallpaper(pending.file, draft.blur) : null;
        if (!current()) return;
        errorKey = "wallpaperUploadError";
        const res = await uploadWallpaper(pending.file);
        if (!current()) return;
        if (!res.success || !res.data) {
          addToast("error", t(errorKey));
          return;
        }
        const url = res.data.wallpaper_url;
        await cacheUploadedWallpaper(resolveAssetUrl(url), pending.file, draft.blur, filtered);
        if (!current()) return;
        useAuthStore.getState().updateUser({ wallpaper_url: url });
        setPending(null);
      } else if (draft.blur && draft.blur !== saved.blur) {
        await resolveWallpaper(remote, scheme, draft.blur);
        if (!current()) return;
      }
      if (changed && !useSettingsStore.getState().saveWallpaperEffects(draft)) {
        addToast("error", t("wallpaperEffectsError"));
        return;
      }
      if (pending && !enabled) setEnabled(true);
      addToast("success", t("wallpaperUpdated"));
    } catch {
      if (current()) addToast("error", t(errorKey));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (saving || !userId) return;
    setSaving(true);
    try {
      const res = await deleteWallpaper();
      if (useAuthStore.getState().user?.id !== userId) return;
      if (!res.success) {
        addToast("error", t("wallpaperRemoveError"));
        return;
      }
      useAuthStore.getState().updateUser({ wallpaper_url: null });
      await clearWallpaperCache();
      addToast("success", t("wallpaperRemoved"));
    } catch {
      if (useAuthStore.getState().user?.id === userId) addToast("error", t("wallpaperRemoveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="wallpaper-settings">
      <h2 className="settings-section-title">{t("wallpaperTitle")}</h2>
      <p className="theme-section-desc">{t("wallpaperDescription")}</p>
      <div className="settings-toggle-row">
        <span>{t("wallpaperEnable")}</span>
        <button type="button" className={`ub-switch${enabled ? " active" : ""}`}
          aria-label={t("wallpaperEnable")} aria-checked={enabled} role="switch"
          disabled={saving || dirty} onClick={() => setEnabled(!enabled)}>
          <span className="ub-switch-thumb" />
        </button>
      </div>
      {(enabled || pending || dirty) && (
        <div className="wallpaper-row">
          <div className="wallpaper-preview" aria-hidden="true" style={{
            "--preview-blur": `${draft.blur / 10}px`,
            "--wallpaper-opacity": 1 - intensity / 100,
          } as CSSProperties}>
            {preview ? <img src={preview} alt="" /> : <div className="wallpaper-art" />}
          </div>
          {(["blur", "intensity"] as const).map((field) => {
            const value = field === "blur" ? draft.blur : intensity;
            return (
              <label className="wallpaper-slider" key={field}>
                <span>{t(field === "blur" ? "wallpaperBlur" : "wallpaperIntensity")}</span>
                <span aria-hidden="true">{value}%</span>
                <input type="range" min={0} max={100} value={value} disabled={saving}
                  aria-valuetext={`${value}%`}
                  onChange={(event) => setDraft({ ...draft, [field]: Number(event.target.value) })} />
              </label>
            );
          })}
          <div className="wallpaper-actions">
            {dirty ? (
              <>
                <button type="button" className="settings-btn" onClick={save} disabled={saving}>
                  {saving ? t("loading") : t("save", { ns: "common" })}
                </button>
                <button type="button" className="settings-btn settings-btn-secondary" disabled={saving}
                  onClick={() => { setPending(null); setDraft(saved); }}>
                  {t("cancel")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="settings-btn" disabled={saving} onClick={() => fileInput.current?.click()}>
                  {path ? t("wallpaperChange") : t("wallpaperChoose")}
                </button>
                {path && (
                  <button type="button" className="settings-btn settings-btn-danger" disabled={saving} onClick={remove}>
                    {t("wallpaperRemove")}
                  </button>
                )}
              </>
            )}
            {(draft.blur !== 0 || draft.intensity !== null) && (
              <button type="button" className="wallpaper-reset" disabled={saving} onClick={() => setDraft(DEFAULT_EFFECTS)}>
                {t("wallpaperReset")}
              </button>
            )}
          </div>
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={selectFile} />
        </div>
      )}
    </section>
  );
}

export default WallpaperSettings;
