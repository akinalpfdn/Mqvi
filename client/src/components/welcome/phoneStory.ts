/** The story on a small screen, the other way round: it starts in the phone and goes on at the computer. */

import { DEFAULT_THEME } from "../../styles/themes";
import { friend, press, set, tell, you, type ChapterPlan, type Frame } from "./story";

const FIRST: Frame = {
  layout: "phone", lines: [], roomLines: [], isFriendTyping: false, draft: null, theme: DEFAULT_THEME,
  settings: null, atThemes: false, sidebar: "chats", tab: "dm", inVoice: false, isSharing: true,
  isWatching: false, isSplit: false, design: 0, spot: null, isPressed: false, isDragging: false,
  phone: "conversation", isRoomChatOpen: false, camera: "whole", isClosing: false,
};

const SCRIPT: ChapterPlan[] = [
  { chapter: "chat", landing: ({ lines }) => lines.length === 1, beats: [
    ...friend("arrived"), ...you("hereNow"), ...friend("toldYou"), ...you("soEasy"),
  ] },
  { chapter: "theme", landing: ({ atThemes }) => atThemes, beats: [
    ...friend("tryTheme"), ...you("hangOn"),
    ...press("phone-leave", { phone: "chats" }),
    ...press("phone-settings", { phone: "settings" }, 18),
    ...press("phone-appearance", { phone: "appearance" }, 18),
    set(18, { atThemes: true, spot: null }),
    ...press("new-theme", { theme: "obsidianRose" }, 26),
    ...press("phone-settings-back", { phone: "settings", atThemes: false }, 28),
    ...press("phone-chats", { phone: "chats" }, 18),
    ...press("phone-friend", { phone: "conversation" }, 18),
    set(18, { spot: null }),
    ...you("lovely", "lines", 6), ...friend("perfect"),
  ] },
  { chapter: "voice", landing: ({ phone }) => phone === "room", beats: [
    ...friend("comeToVoice"), ...you("amOutside"),
    ...press("phone-leave", { phone: "chats" }),
    ...press("phone-servers", { phone: "servers" }, 18),
    ...press("phone-server", { phone: "server" }, 18),
    ...press("phone-channel", { phone: "room" }, 20),
  ] },
  { chapter: "stream", landing: ({ isWatching }) => isWatching, beats: [
    ...press("phone-watch", { isWatching: true }, 24),
    set(18, { spot: null }),
    ...friend("thisGame", "roomLines", 34),
    ...press("phone-chat", { isRoomChatOpen: true }, 16),
    set(18, { spot: null }),
    ...you("greatWork", "roomLines", 6), ...you("gotHome", "roomLines"),
    ...friend("useComputer", "roomLines"), ...you("switching", "roomLines"),
  ] },
  { chapter: "computer", landing: ({ design }) => design === 1, beats: [
    set(16, { layout: "app", isWatching: false }),
    set(40, {}),
    set(36, { camera: "side" }),
    ...press("servers", { sidebar: "servers" }, 26),
    ...press("voice-channel", { inVoice: true, tab: "voice" }, 16),
    set(18, { camera: "room", spot: null }),
    ...press("watch", { isWatching: true }, 24),
    set(14, { camera: "board", spot: null }),
    set(22, { design: 1 }),
    set(70, { camera: "panels" }),
    set(22, { spot: "dm-tab" }),
    set(14, { isPressed: true }),
    set(4, { isDragging: true, spot: "split" }),
    set(26, { isPressed: false, isDragging: false, isSplit: true }),
    set(20, { camera: "chat", spot: null }),
    ...friend("alsoLogo", "lines", 24),
    set(24, { camera: "stream" }),
    set(22, { design: 2 }), set(32, { design: 3 }),
    set(36, { camera: "chat" }),
    ...you("looksGood", "lines", 24), ...friend("newProject"), ...you("noName"),
  ] },
  { chapter: "join", landing: ({ isClosing }) => isClosing, beats: [
    ...friend("joinUs"), set(24, { isClosing: true }),
  ] },
];

export const phoneStory = tell(FIRST, SCRIPT);
