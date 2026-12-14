import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { useAuthStore } from "../../stores/authStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWallpaperStore } from "../../stores/wallpaperStore";
import { themeScheme } from "../../styles/themes";
import { MAX_AVATAR_UPLOAD_SIZE } from "../../utils/constants";
import { DEFAULT_EFFECTS, wallpaperIntensity, type WallpaperEffects } from "../../utils/wallpaperBlur";
import { resolveOriginal, wallpaperSource } from "../../utils/wallpaperCache";
import { useSettingsDraft } from "./phoneSettingsNavigation";

function useOriginalPreview(userId?: string, path?: string | null) {
  const [preview, setPreview] = useState<{ userId: string; path: string; url: string } | null>(null);
  useEffect(() => {
    if (!userId || !path) return;
    let cancelled = false;
    let url: string | undefined;
    resolveOriginal(wallpaperSource(userId, path)).then((blob) => {
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setPreview({ userId, path, url });
    }).catch(() => {
      // Use the built-in preview while the original is unavailable.
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [userId, path]);
  return preview && preview.userId === userId && preview.path === path ? preview.url : null;
}

function WallpaperSettings() {
  const { t } = useTranslation("settings");
  const enabled = useSettingsStore((s) => s.wallpaperEnabled);
  const setEnabled = useSettingsStore((s) => s.setWallpaperEnabled);
  const scheme = useSettingsStore((s) => themeScheme(s.themeId));
  const saved = useSettingsStore((s) => s.wallpaperEffects);
  const setPreview = useSettingsStore((s) => s.setPendingWallpaperPreviewUrl);
  const userId = useAuthStore((s) => s.user?.id);
  const path = useAuthStore((s) => s.user?.wallpaper_url);
  const saving = useWallpaperStore((s) => s.busy);
  const apply = useWallpaperStore((s) => s.apply);
  const notifyRejected = useFileRejectionNotice();
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ file: File; url: string } | null>(null);
  const [edits, setDraft] = useState<WallpaperEffects | null>(null);
  const draft = edits ?? saved;
  const changed = draft.blur !== saved.blur || draft.intensity !== saved.intensity;
  const dirty = !!pending || changed;
  const remote = useOriginalPreview(enabled ? userId : undefined, path);
  const preview = pending?.url ?? remote;
  const intensity = wallpaperIntensity(draft, !!(pending || path), scheme);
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
    if (!dirty) return;
    const result = await apply({ type: "save", file: pending?.file ?? null, effects: draft });
    if (result) setPending(null);
    if (result === "saved") setDraft(null);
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
                  onClick={() => { setPending(null); setDraft(null); }}>
                  {t("cancel")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="settings-btn" disabled={saving} onClick={() => fileInput.current?.click()}>
                  {path ? t("wallpaperChange") : t("wallpaperChoose")}
                </button>
                {path && (
                  <button type="button" className="settings-btn settings-btn-danger" disabled={saving} onClick={() => apply({ type: "remove" })}>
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
