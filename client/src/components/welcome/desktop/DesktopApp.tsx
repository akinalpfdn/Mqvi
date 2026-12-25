import { IconMembers } from "../../shared/Icons";
import { infoIn, useChats } from "../chatsContext";
import type { Story } from "../useStory";
import DesktopPanels from "./DesktopPanels";
import DesktopSettings from "./DesktopSettings";
import DesktopSidebar from "./DesktopSidebar";
import InfoPanel from "./InfoPanel";

/** Mqvi on a computer, as the story has it now. */
export default function DesktopApp({ story }: { story: Story }) {
  const { frame, before } = story;
  const view = useChats()?.view;
  const info = frame.layout === "app" ? infoIn(view) : null;
  const isOpening = !!frame.settings && !before.settings;
  const isClosing = !frame.settings && !!before.settings;
  const hasSettings = !!frame.settings || isClosing;
  const isAway = frame.layout === "phone" && before.layout === "phone";
  // The invitation and an opened conversation are the only things in it that can be used.
  const isOpen = (frame.isClosing && !isAway) || !!info;
  return (
    <div className="welcome-app" data-fold data-away={isAway} aria-hidden={!isOpen} inert={!isOpen}>
      <div className="mqvi-app" data-covered={hasSettings} data-fresh={isOpening ? "fade-out" : isClosing ? "fade" : undefined}>
        <DesktopSidebar story={story} info={info} />
        <div className="app-body">
          <div className="main-area">
            {info ? <InfoPanel id={info} /> : <DesktopPanels story={story} />}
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
