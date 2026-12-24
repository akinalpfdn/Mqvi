import { useTranslation } from "react-i18next";
import Appearance from "../Appearance";
import type { Motion } from "../useEntrances";
import type { Story } from "../useStory";
import { useThemesScroll } from "../useThemesScroll";

/** The appearance page of the phone's settings. */
export default function PhoneAppearance({ story, motion }: { story: Story; motion?: Motion }) {
  const { t } = useTranslation("settings");
  const { frame, before, head } = story;
  // While it leaves it stays where it was.
  const { atThemes } = frame.phone === "appearance" ? frame : before;
  const { content, themes } = useThemesScroll(head, atThemes, atThemes && !before.atThemes, frame.phone);

  return (
    <div className="phone-page phone-settings" inert data-fresh={motion}>
      <div className="settings-panel">
        <header className="settings-topbar">
          <button type="button" className="settings-topbar-btn phone-settings-back" data-spot="phone-settings-back">
            <svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7" /></svg>
          </button>
          <h1 className="settings-topbar-title">{t("appearance")}</h1>
        </header>
        <div className="settings-content" ref={content}><Appearance isPhone theme={frame.theme} themes={themes} /></div>
      </div>
    </div>
  );
}
