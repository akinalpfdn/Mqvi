/** The page's story: what the friend and the visitor say and do, as one still picture per beat.
 *  Scrolling moves through it, so every beat has a length on the page instead of a time. */

import { DEFAULT_THEME, type ThemeId } from "../../styles/themes";

export const LINES = {
  arrived: "friend", hereNow: "you", toldYou: "friend", soEasy: "you",
  tryTheme: "friend", hangOn: "you", lovely: "you", perfect: "friend",
  comeToVoice: "friend", cannotTalk: "you",
  howIsLogo: "friend", looksGood: "you", newProject: "friend", keepSecret: "you",
  usePhone: "friend", switching: "you",
  myGame: "friend", greatWork: "you",
  joinUs: "friend",
} as const;
export type LineId = keyof typeof LINES;
export type Line = { id: LineId; delivered: boolean };

/** Something on the drawn screen that the visitor's hand goes to. */
export type Spot =
  | "settings" | "appearance" | "new-theme" | "close-settings"
  | "servers" | "voice-channel" | "watch" | "dm-tab" | "split"
  | "phone-servers" | "phone-server" | "phone-channel" | "phone-watch"
  | "phone-chat" | "phone-chat-close" | "phone-back" | "phone-server-back" | "phone-chats" | "phone-friend";

export type PhoneScreen = "chats" | "servers" | "server" | "room" | "conversation";

export type Frame = {
  layout: "app" | "phone";
  lines: Line[];
  roomLines: Line[];
  isFriendTyping: boolean;
  /** The line the visitor is writing. */
  draft: LineId | null;
  theme: ThemeId;
  settings: "profile" | "appearance" | null;
  atThemes: boolean;
  sidebar: "chats" | "servers";
  tab: "dm" | "voice";
  inVoice: boolean;
  isSharing: boolean;
  isWatching: boolean;
  isSplit: boolean;
  /** How far the friend has come with the logo. */
  design: 0 | 1 | 2 | 3;
  spot: Spot | null;
  isPressed: boolean;
  isDragging: boolean;
  phone: PhoneScreen;
  isRoomChatOpen: boolean;
  isClosing: boolean;
};

/** `length` is how far the page scrolls (in hundredths of the window's height) before the change. */
type Beat = { length: number; change: (frame: Frame) => Partial<Frame> };

/** Room for a new line, window or page to finish coming in. */
const ENTER = 12;

const set = (length: number, change: Partial<Frame>): Beat => ({ length, change: () => change });

function add(list: "lines" | "roomLines", id: LineId): Beat["change"] {
  return (frame) => ({ isFriendTyping: false, draft: null, [list]: [...frame[list], { id, delivered: false }] });
}

function friend(id: LineId, list: "lines" | "roomLines" = "lines", length = ENTER): Beat[] {
  return [set(length, { isFriendTyping: true }), { length: 8, change: add(list, id) }];
}

function you(id: LineId, list: "lines" | "roomLines" = "lines", length = ENTER): Beat[] {
  return [
    set(length, { draft: id }),
    { length: 16, change: add(list, id) },
    { length: ENTER, change: (frame) => ({ [list]: frame[list].map((line) => ({ ...line, delivered: true })) }) },
  ];
}

/** The hand goes there, presses, and the screen answers. */
function press(spot: Spot, change: Partial<Frame>, length = ENTER): Beat[] {
  return [set(length, { spot }), set(14, { isPressed: true }), set(4, { isPressed: false, ...change })];
}

/** `landing` is the picture the chapter's name in the top bar leads to. */
type ChapterPlan = { chapter: Chapter; landing: (frame: Frame) => boolean; beats: Beat[] };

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

export const CHAPTERS = ["chat", "theme", "voice", "stream", "phone", "join"] as const;
export type Chapter = typeof CHAPTERS[number];

const FIRST: Frame = {
  layout: "app", lines: [], roomLines: [], isFriendTyping: false, draft: null, theme: DEFAULT_THEME,
  settings: null, atThemes: false, sidebar: "chats", tab: "dm", inVoice: false, isSharing: false,
  isWatching: false, isSplit: false, design: 0, spot: null, isPressed: false, isDragging: false,
  phone: "chats", isRoomChatOpen: false, isClosing: false,
};

/** BEATS[i] leads from FRAMES[i] to FRAMES[i + 1]. */
const BEATS: Beat[] = SCRIPT.flatMap(({ beats }) => beats);
export const FRAMES: Frame[] = [FIRST];
for (const beat of BEATS) {
  const last = FRAMES[FRAMES.length - 1];
  FRAMES.push({ ...last, ...beat.change(last) });
}

/** The last picture stays a little before the page's end. */
const LENGTHS = [...BEATS.map(({ length }) => length), 40];
const STARTS = LENGTHS.map((_, index) => LENGTHS.slice(0, index).reduce((sum, length) => sum + length, 0));

/** The picture at a position, and how far the page is through it. */
export function pictureAt(position: number): { index: number; share: number } {
  let index = STARTS.length - 1;
  while (index > 0 && STARTS[index] > position) index--;
  return { index, share: Math.min(1, Math.max(0, (position - STARTS[index]) / LENGTHS[index])) };
}

export const startOf = (index: number) => STARTS[index];

/** The share of a picture in which what is new in it comes in. */
export const ENTER_SHARE = 0.85;
const settled = (index: number) => STARTS[index] + LENGTHS[index] * ENTER_SHARE;

/** The friend's first line arrives by itself. The unscrolled page rests there and scrolling takes over. */
export const OPENING = 2;
export const REST = settled(OPENING);
export const END = STARTS[STARTS.length - 1] + LENGTHS[LENGTHS.length - 1];

const LAST_OF = SCRIPT.map((_, index) => SCRIPT.slice(0, index + 1).reduce((sum, { beats }) => sum + beats.length, 0));
export const chapterAt = (index: number): Chapter => SCRIPT[Math.max(0, LAST_OF.findIndex((last) => index <= last))].chapter;

export function landingOf(chapter: Chapter): number {
  return settled(FRAMES.findIndex(SCRIPT.find((plan) => plan.chapter === chapter)!.landing));
}
