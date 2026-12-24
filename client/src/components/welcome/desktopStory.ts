/** The story on a computer: it starts in the app there and goes on in the phone. */

import { DEFAULT_THEME } from "../../styles/themes";
import { ENTER, friend, press, set, tell, you, type ChapterPlan, type Frame } from "./story";

const FIRST: Frame = {
  layout: "app", lines: [], roomLines: [], isFriendTyping: false, draft: null, theme: DEFAULT_THEME,
  settings: null, atThemes: false, sidebar: "chats", tab: "dm", inVoice: false, isSharing: false,
  isWatching: false, isSplit: false, design: 0, spot: null, isPressed: false, isDragging: false,
  phone: "chats", isRoomChatOpen: false, camera: null, isClosing: false,
};

const SCRIPT: ChapterPlan[] = [
  { chapter: "chat", landing: ({ lines }) => lines.length === 1, beats: [
    ...friend("arrived"), ...you("hereNow"), ...friend("toldYou"), ...you("soEasy"),
  ] },
  { chapter: "theme", landing: ({ atThemes }) => atThemes, beats: [
    ...friend("tryTheme"), ...you("hangOn"),
    ...press("settings", { settings: "profile" }),
    ...press("appearance", { settings: "appearance" }, 16),
    set(6, { atThemes: true }),
    ...press("new-theme", { theme: "obsidianRose" }, 24),
    ...press("close-settings", { settings: null, atThemes: false }, 18),
    set(ENTER, { spot: null }),
    ...you("lovely", "lines", 6), ...friend("perfect"),
  ] },
  { chapter: "voice", landing: ({ inVoice }) => inVoice, beats: [
    ...friend("comeToVoice"), ...you("cannotTalk"),
    ...press("servers", { sidebar: "servers" }),
    ...press("voice-channel", { inVoice: true, tab: "voice" }, 16),
    set(18, { spot: null }),
  ] },
  { chapter: "stream", landing: ({ design }) => design === 1, beats: [
    set(6, { isSharing: true }),
    ...press("watch", { isWatching: true, design: 1, spot: null }),
    set(70, { spot: "dm-tab" }),
    set(14, { isPressed: true }),
    set(4, { isDragging: true, spot: "split" }),
    set(26, { isPressed: false, isDragging: false, isSplit: true }),
    set(24, { spot: null, design: 2 }),
    ...friend("howIsLogo", "lines", 30), set(ENTER, { design: 3 }), ...you("looksGood", "lines", 30),
    ...friend("newProject"), ...you("keepSecret"), ...friend("usePhone"), ...you("switching"),
  ] },
  { chapter: "phone", landing: ({ layout }) => layout === "phone", beats: [
    set(14, { layout: "phone" }),
    ...press("phone-servers", { phone: "servers" }, 90),
    ...press("phone-server", { phone: "server" }, 18),
    ...press("phone-channel", { phone: "room", isWatching: false }, 22),
    ...press("phone-watch", { isWatching: true }, 24),
    set(20, { spot: null }),
    ...friend("myGame", "roomLines", 16),
    ...press("phone-chat", { isRoomChatOpen: true }),
    set(18, { spot: null }),
    ...you("greatWork", "roomLines", 6),
    ...press("phone-chat-close", { isRoomChatOpen: false }),
    set(18, { spot: null }),
  ] },
  { chapter: "join", landing: ({ isClosing }) => isClosing, beats: [
    ...press("phone-back", { phone: "server" }, 6),
    ...press("phone-server-back", { phone: "servers" }, 20),
    ...press("phone-chats", { phone: "chats" }, 20),
    ...friend("joinUs", "lines", 20),
    ...press("phone-friend", { phone: "conversation" }),
    set(24, { spot: null, isClosing: true }),
  ] },
];

export const desktopStory = tell(FIRST, SCRIPT);
