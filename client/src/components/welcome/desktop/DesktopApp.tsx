import { IconMembers } from "../../shared/Icons";
import type { Story } from "../useStory";
import DesktopPanels from "./DesktopPanels";
import DesktopSettings from "./DesktopSettings";
import DesktopSidebar from "./DesktopSidebar";

/** Mqvi on a computer, as the story has it now. */
export default function DesktopApp({ story }: { story: Story }) {
  const { frame, before } = story;
  const isOpening = !!frame.settings && !before.settings;
  const isClosing = !frame.settings && !!before.settings;
  const hasSettings = !!frame.settings || isClosing;
  const isAway = frame.layout === "phone" && before.layout === "phone";
  // The invitation is the only thing in it that can be used.
  const isOpen = frame.isClosing && !isAway;
  return (
    <div className="welcome-app" data-fold data-away={isAway} aria-hidden={!isOpen} inert={!isOpen}>
      <div className="mqvi-app" data-covered={hasSettings} data-fresh={isOpening ? "fade-out" : isClosing ? "fade" : undefined}>
        <DesktopSidebar story={story} />
        <div className="app-body">
          <div className="main-area">
            <DesktopPanels story={story} />
            <div className="members-panel" inert>
              <button type="button" className="members-fab"><IconMembers width={16} height={16} /></button>
            </div>
          </div>
        </div>
      </div>
      {hasSettings && <DesktopSettings story={story} motion={isOpening ? "pop" : isClosing ? "pop-out" : undefined} />}
    </div>
  );
}
