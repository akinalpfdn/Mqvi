import type { Motion } from "../useEntrances";
import { infoIn, useChats } from "../chatsContext";
import type { Story } from "../useStory";
import "../../chat/PhoneChat.css";
import "../../layout/MobileInbox.css";
import "../../layout/PhoneChannels.css";
import "../../layout/PhoneNavigation.css";
import "../../settings/PhoneSettings.css";
import PhoneAppearance from "./PhoneAppearance";
import PhoneCallBar from "./PhoneCallBar";
import PhoneConversation from "./PhoneConversation";
import PhoneHome from "./PhoneHome";
import PhoneInfo from "./PhoneInfo";
import PhoneRoom from "./PhoneRoom";
import PhoneServer from "./PhoneServer";

/** What moves when the phone goes from one screen to the next. Both screens are drawn while it does. */
const MOVES: Record<string, { home?: Motion; server?: Motion; room?: Motion; conversation?: Motion; appearance?: Motion }> = {
  "servers>server": { home: "under-page", server: "page" },
  "server>servers": { home: "under-page-out", server: "page-out" },
  "server>room": { server: "under-room", room: "room" },
  "room>server": { server: "under-room-out", room: "room-out" },
  "chats>conversation": { home: "under-page", conversation: "page" },
  "conversation>chats": { home: "under-page-out", conversation: "page-out" },
  "settings>appearance": { home: "under-page", appearance: "page" },
  "appearance>settings": { home: "under-page-out", appearance: "page-out" },
};

/** Mqvi on a phone, as the story has it now. On a phone itself it fills the page and needs no status bar of its own. */
export default function PhoneApp({ story: told, isFull }: { story: Story; isFull?: boolean }) {
  const view = useChats()?.view;
  const isVisiting = !!view && told.frame.layout === "phone";
  const story = isVisiting ? atList(told) : told;
  const info = isVisiting ? infoIn(view) : null;
  const { frame, before } = story;
  const { phone } = frame;
  const move = MOVES[`${before.phone}>${phone}`] ?? {};
  const isMinimized = phone !== "room" && frame.roomLines.length > 0;
  const isHomeCovered = !!info || (phone === "server" || phone === "room" || phone === "conversation" || phone === "appearance") && !move.home;
  // It stands beside the computer until the page goes closer to that.
  const isAway = frame.layout === "app" && before.camera !== "whole";
  const isLeaving = !isAway && frame.camera !== before.camera;
  const isOpen = (frame.isClosing && frame.layout === "phone") || !!info;

  return (
    <div className="welcome-phone" data-fold data-away={isAway} data-fresh={isLeaving ? "fade-out" : undefined}
      aria-hidden={!isOpen} inert={!isOpen}>
      <div className="welcome-phone-screen">
        {!isFull && <PhoneStatus />}
        <div className="mqvi-app mobile phone-layout">
          <div className="app-body">
            {isMinimized && <PhoneCallBar />}
            <div className="phone-stack">
              <PhoneHome story={story} isCovered={isHomeCovered} motion={move.home} />
              {(phone === "server" || phone === "room" || move.server) && <PhoneServer story={story} motion={move.server} />}
              {(phone === "room" || move.room) && <PhoneRoom story={story} motion={move.room} />}
              {(phone === "appearance" || move.appearance) && <PhoneAppearance story={story} motion={move.appearance} />}
              {(phone === "conversation" || move.conversation) && <PhoneConversation story={story} motion={move.conversation} />}
              {info && <PhoneInfo id={info} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The visitor has left the story's screen for the list of conversations. */
function atList(story: Story): Story {
  const frame = { ...story.frame, phone: "chats" as const, spot: null };
  return { ...story, frame, before: frame };
}

function PhoneStatus() {
  return (
    <div className="welcome-phone-status">
      <span>9:41</span>
      <svg width="60" height="14" viewBox="0 0 60 14" fill="currentColor">
        <path d="M0 9h3v4H0zM5 7h3v6H5zM10 4h3v9h-3zM15 1h3v12h-3z" />
        <path d="M28 13l2.6-3a4 4 0 0 0-5.2 0zM23.4 7.7l1.5 1.7a5 5 0 0 1 6.2 0l1.5-1.7a7.2 7.2 0 0 0-9.2 0z" />
        <path fillRule="evenodd" d="M41 1h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H41a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3zm0 1.2A1.8 1.8 0 0 0 39.2 4v6A1.8 1.8 0 0 0 41 11.8h13a1.8 1.8 0 0 0 1.8-1.8V4A1.8 1.8 0 0 0 54 2.2zM41 3.500h11v7H41zM58 5h1.5v4H58z" />
      </svg>
    </div>
  );
}
