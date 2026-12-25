import { useTranslation } from "react-i18next";
import { applySwatches, DARK_THEMES, THEMES } from "../../../styles/themes";
import { useChats } from "../chatsContext";

/** The dark themes. The drawn app is dark, so only these can be tried on it. */
export default function ThemesArt() {
  const { t } = useTranslation("settings");
  const chats = useChats();
  return (
    <div className="welcome-art welcome-art-themes">
      {DARK_THEMES.map((id) => (
        <button type="button" key={id} aria-pressed={id === chats?.theme} onClick={() => chats?.tryTheme(id)}>
          <span className="theme-swatches" ref={(node) => applySwatches(node, THEMES[id])}>
            {THEMES[id].swatches.map((colour) => <span key={colour} className="theme-swatch" />)}
          </span>
          {t(THEMES[id].nameKey)}
        </button>
      ))}
    </div>
  );
}
