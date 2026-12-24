/** What the page's two stories are made of: one still picture per beat.
 *  Scrolling moves through them, so every beat has a length on the page instead of a time. */

import type { ThemeId } from "../../styles/themes";

export const LINES = {
  arrived: "friend", hereNow: "you", toldYou: "friend", soEasy: "you",
  tryTheme: "friend", hangOn: "you", lovely: "you", perfect: "friend",
  comeToVoice: "friend", cannotTalk: "you",
  howIsLogo: "friend", looksGood: "you", newProject: "friend", keepSecret: "you",
  usePhone: "friend", switching: "you",
  myGame: "friend", greatWork: "you",
  amOutside: "you", thisGame: "friend", gotHome: "you", useComputer: "friend", alsoLogo: "friend", noName: "you",
  joinUs: "friend",
} as const;
export type LineId = keyof typeof LINES;
export type Line = { id: LineId; delivered: boolean };

/** Something on the drawn screen that the visitor's hand goes to. */
export type Spot =
  | "settings" | "appearance" | "new-theme" | "close-settings"
  | "servers" | "voice-channel" | "watch" | "dm-tab" | "split"
  | "phone-servers" | "phone-server" | "phone-channel" | "phone-watch"
  | "phone-chat" | "phone-chat-close" | "phone-back" | "phone-server-back" | "phone-chats" | "phone-friend"
  | "phone-leave" | "phone-settings" | "phone-appearance" | "phone-settings-back";

export type PhoneScreen = "chats" | "servers" | "settings" | "server" | "room" | "conversation" | "appearance";

/** What a small screen shows of the computer. */
export type Camera = "whole" | "side" | "room" | "board" | "panels" | "stream" | "chat";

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
  /** Null where the computer fills the page. */
  camera: Camera | null;
  isClosing: boolean;
};

/** `length` is how far the page scrolls (in hundredths of the window's height) before the change. */
type Beat = { length: number; change: (frame: Frame) => Partial<Frame> };

/** Room for a new line, window or page to finish coming in. */
export const ENTER = 12;

export const set = (length: number, change: Partial<Frame>): Beat => ({ length, change: () => change });

function add(list: "lines" | "roomLines", id: LineId): Beat["change"] {
  return (frame) => ({ isFriendTyping: false, draft: null, [list]: [...frame[list], { id, delivered: false }] });
}

export function friend(id: LineId, list: "lines" | "roomLines" = "lines", length = ENTER): Beat[] {
  return [set(length, { isFriendTyping: true }), { length: 8, change: add(list, id) }];
}

export function you(id: LineId, list: "lines" | "roomLines" = "lines", length = ENTER): Beat[] {
  return [
    set(length, { draft: id }),
    { length: 16, change: add(list, id) },
    { length: ENTER, change: (frame) => ({ [list]: frame[list].map((line) => ({ ...line, delivered: true })) }) },
  ];
}

/** The hand goes there, presses, and the screen answers. */
export function press(spot: Spot, change: Partial<Frame>, length = ENTER): Beat[] {
  return [set(length, { spot }), set(14, { isPressed: true }), set(4, { isPressed: false, ...change })];
}

export type Chapter = "chat" | "theme" | "voice" | "stream" | "phone" | "computer" | "join";
/** `landing` is the picture the chapter's name in the top bar leads to. */
export type ChapterPlan = { chapter: Chapter; landing: (frame: Frame) => boolean; beats: Beat[] };

/** The share of a picture in which what is new in it comes in. */
export const ENTER_SHARE = 0.85;
/** The picture with the friend's first line. It arrives by itself. */
export const OPENING = 2;
/** The last picture stays a little before the page's end. */
const LAST_LENGTH = 40;

/** Everything a story's page needs to know. Positions are in hundredths of the window's height. */
export type StoryPlan = {
  frames: Frame[];
  chapters: Chapter[];
  /** Everything said in it, in order. */
  lines: LineId[];
  /** The unscrolled page rests here and scrolling takes over. */
  rest: number;
  end: number;
  startOf: (index: number) => number;
  /** The picture at a position, and how far the page is through it. */
  pictureAt: (position: number) => { index: number; share: number };
  chapterAt: (index: number) => Chapter;
  landingOf: (chapter: Chapter) => number;
};

/** Plays the script through from its first picture. */
export function tell(first: Frame, script: ChapterPlan[]): StoryPlan {
  const frames = [first];
  const starts = [0];
  const parts = [script[0].chapter];
  const lines: LineId[] = [];
  for (const { chapter, beats } of script) {
    for (const { length, change } of beats) {
      const last = frames[frames.length - 1];
      const next = { ...last, ...change(last) };
      for (const list of ["lines", "roomLines"] as const) {
        if (next[list].length > last[list].length) lines.push(next[list][next[list].length - 1].id);
      }
      frames.push(next);
      starts.push(starts[starts.length - 1] + length);
      parts.push(chapter);
    }
  }
  const end = starts[starts.length - 1] + LAST_LENGTH;
  const lengthOf = (index: number) => (starts[index + 1] ?? end) - starts[index];
  const settled = (index: number) => starts[index] + lengthOf(index) * ENTER_SHARE;

  return {
    frames, lines, end,
    chapters: script.map(({ chapter }) => chapter),
    rest: settled(OPENING),
    startOf: (index) => starts[index],
    pictureAt: (position) => {
      let index = starts.length - 1;
      while (index > 0 && starts[index] > position) index--;
      return { index, share: Math.min(1, Math.max(0, (position - starts[index]) / lengthOf(index))) };
    },
    chapterAt: (index) => parts[index],
    landingOf: (chapter) => settled(frames.findIndex(script.find((plan) => plan.chapter === chapter)!.landing)),
  };
}
