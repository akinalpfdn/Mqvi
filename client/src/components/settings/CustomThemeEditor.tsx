import { useState } from "react";
import { useTranslation } from "react-i18next";
import { HexColorPicker } from "react-colorful";
import { useSettingsStore } from "../../stores/settingsStore";
import {
  CUSTOM_COLORS, DARK_THEMES, DEFAULT_LIGHT_THEME, DEFAULT_THEME, LIGHT_THEMES, THEMES,
  applyPalette, customPalette, isHex, isLegacyTheme, isThemeId, sameCustomTheme, themeFromPreset, themeIssue,
  type CustomTheme, type ThemeScheme,
} from "../../styles/themes";
import { useSettingsDetail, useSettingsDraft } from "./phoneSettingsNavigation";
import "./CustomThemeEditor.css";

const labels = {
  base: "themeBase",
  bubble: "themeBubble",
  text: "themeText",
  primary: "themePrimary",
  secondary: "themeSecondary",
} as const;

type ColorKey = typeof CUSTOM_COLORS[number];
type Props = { initial: CustomTheme; onClose: () => void };

export default function CustomThemeEditor({ initial, onClose }: Props) {
  const { t } = useTranslation("settings");
  const save = useSettingsStore((s) => s.saveCustomTheme);
  const [scheme, setScheme] = useState(initial.scheme);
  // Switching between light and dark keeps the draft on each side until Save or Cancel.
  const [drafts, setDrafts] = useState(() => ({
    light: initial.scheme === "light" ? initial : themeFromPreset(DEFAULT_LIGHT_THEME),
    dark: initial.scheme === "dark" ? initial : themeFromPreset(DEFAULT_THEME),
  }));
  const [field, setField] = useState<ColorKey>("primary");
  const [hexInput, setHexInput] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const draft = drafts[scheme];
  const issue = hexInput !== null ? "themeInvalidHex" : themeIssue(draft);
  const presets = scheme === "dark" ? DARK_THEMES : LIGHT_THEMES;
  const preview = customPalette(draft);
  useSettingsDetail(onClose);
  useSettingsDraft(!sameCustomTheme(draft, initial) || hexInput !== null, saving);

  function update(next: CustomTheme) {
    setDrafts((prev) => ({ ...prev, [next.scheme]: next }));
    setHexInput(null);
    setFailed(false);
  }

  function chooseScheme(next: ThemeScheme) {
    setScheme(next);
    setHexInput(null);
    setFailed(false);
  }

  function changeColor(value: string) {
    const hex = value.startsWith("#") ? value : "#" + value;
    if (!isHex(hex)) {
      setHexInput(value);
      return;
    }
    update({ ...draft, [field]: hex.toUpperCase() });
  }

  async function commit() {
    if (saving || issue) return;
    setSaving(true);
    if (await save(draft)) {
      onClose();
    } else {
      setSaving(false);
      setFailed(true);
    }
  }

  return (
    <section className="custom-theme" aria-label={t("themeCustom")}>
      <div className="custom-theme-head">
        <h3>{t("themeCustom")}</h3>
        <div className="custom-theme-scheme">
          {(["dark", "light"] as const).map((mode) => (
            <button type="button" key={mode} disabled={saving} aria-pressed={scheme === mode}
              onClick={() => chooseScheme(mode)}>{t(mode === "light" ? "themeLight" : "themeDark")}</button>
          ))}
        </div>
      </div>
      <fieldset disabled={saving}>
        <label className="custom-theme-source">
          {t("themeFrom")}
          <select className="settings-select" value={draft.source} onChange={(event) => {
            const value = event.target.value;
            if (isThemeId(value)) update(themeFromPreset(value));
          }}>
            {isLegacyTheme(initial.source) && scheme === initial.scheme &&
              <option value={initial.source}>{t(THEMES[initial.source].nameKey)}</option>}
            {presets.map((id) => <option key={id} value={id}>{t(THEMES[id].nameKey)}</option>)}
          </select>
        </label>
        <div className="custom-theme-body">
          <div className="custom-theme-sample" ref={(node) => { if (node) applyPalette(node, preview); }}>
            <span className="custom-theme-incoming"><strong>mqvi</strong>{t("themeSample")}</span>
            <span className="custom-theme-outgoing">{t("themeReply")}</span>
          </div>
          <div className="custom-theme-controls">
            <div className="custom-theme-colors">
              {CUSTOM_COLORS.map((key) => (
                <button type="button" key={key} aria-pressed={field === key}
                  aria-label={t(labels[key])} title={t(labels[key])}
                  onClick={() => { setField(key); setHexInput(null); }}>
                  <span ref={(node) => { node?.style.setProperty("--sample-color", draft[key]); }} />
                </button>
              ))}
            </div>
            <label className="custom-theme-hex">
              {t(labels[field])}
              <input className="settings-input" type="text" spellCheck={false} autoComplete="off" maxLength={7}
                value={hexInput ?? draft[field].toUpperCase()} aria-invalid={hexInput !== null}
                onChange={(event) => changeColor(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void commit(); }} />
            </label>
            <HexColorPicker color={draft[field]} onChange={changeColor} />
          </div>
        </div>
      </fieldset>
      {(issue || failed) && <p role="alert">{t(issue ?? "themeSaveFailed")}</p>}
      <div className="custom-theme-actions">
        <button type="button" className="wallpaper-reset" disabled={saving}
          onClick={() => update(themeFromPreset(draft.source))}>{t("themeReset")}</button>
        <button type="button" className="settings-btn settings-btn-secondary" disabled={saving}
          onClick={onClose}>{t("cancel")}</button>
        <button type="button" className="settings-btn" disabled={saving || !!issue}
          onClick={commit}>{t(saving ? "saving" : "save")}</button>
      </div>
    </section>
  );
}
