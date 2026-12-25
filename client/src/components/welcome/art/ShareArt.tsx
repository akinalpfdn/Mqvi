import { useTranslation } from "react-i18next";
import { desktopStory } from "../desktopStory";
import Glyph from "../Glyph";
import LogoStream from "../LogoStream";
import type { Story } from "../useStory";

const FRAME = desktopStory.frames.find(({ design }) => design === 3)!;
/** The friend's drawing, finished. */
const DONE: Story = { frame: FRAME, before: FRAME, index: 0, head: { share: 1, subscribe: () => () => {} } };

/** A screen somebody shares. */
export default function ShareArt() {
  const { t } = useTranslation("welcome");
  return (
    <div className="welcome-art-share">
      <LogoStream story={DONE} />
      <span className="screen-share-panel-label">
        <span className="screen-share-name">{t("friend")}</span>
        <span className="vp-live-viewers"><Glyph name="eye" size={14} />3</span>
      </span>
    </div>
  );
}
