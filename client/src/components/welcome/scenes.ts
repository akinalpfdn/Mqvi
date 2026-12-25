/** Where the drawn apps' controls lead: a visitor's press goes to the picture in which the story has done the same. */

import { ENTER_SHARE, type Frame, type Spot, type StoryPlan } from "./story";

const onComputer = (shows: (frame: Frame) => boolean) => (frame: Frame) => frame.layout === "app" && shows(frame);
const onPhone = (shows: (frame: Frame) => boolean) => (frame: Frame) => frame.layout === "phone" && shows(frame);

/** What the screen shows after a press. */
const SCENES = {
  settings: onComputer(({ settings }) => settings === "profile"),
  appearance: onComputer(({ settings }) => settings === "appearance"),
  "new-theme": onComputer(({ settings, theme }) => settings === "appearance" && theme === "obsidianRose"),
  "close-settings": onComputer(({ settings }) => !settings),
  chats: onComputer(({ sidebar }) => sidebar === "chats"),
  servers: onComputer(({ sidebar }) => sidebar === "servers"),
  "voice-channel": onComputer(({ inVoice }) => inVoice),
  watch: onComputer(({ isWatching }) => isWatching),
  "dm-tab": onComputer(({ tab, isSplit }) => tab === "dm" || isSplit),
  "phone-chats": onPhone(({ phone }) => phone === "chats"),
  "phone-servers": onPhone(({ phone }) => phone === "servers"),
  "phone-settings": onPhone(({ phone }) => phone === "settings"),
  "phone-appearance": onPhone(({ phone }) => phone === "appearance"),
  "phone-settings-back": onPhone(({ phone }) => phone === "settings"),
  "phone-friend": onPhone(({ phone }) => phone === "conversation"),
  "phone-server": onPhone(({ phone }) => phone === "server"),
  "phone-server-back": onPhone(({ phone }) => phone === "servers"),
  "phone-channel": onPhone(({ phone }) => phone === "room"),
  "phone-back": onPhone(({ phone }) => phone === "server"),
  "phone-watch": onPhone(({ phone, isWatching }) => phone === "room" && isWatching),
  "phone-chat": onPhone(({ isRoomChatOpen }) => isRoomChatOpen),
  "phone-chat-close": onPhone(({ phone, isRoomChatOpen }) => phone === "room" && !isRoomChatOpen),
} satisfies Partial<Record<Spot | "chats", (frame: Frame) => boolean>>;
export type Scene = keyof typeof SCENES;

export const isScene = (name: string | undefined): name is Scene => !!name && name in SCENES;

/** These return to a screen the visitor knows: the nearest such picture, before or after. The others go on with the story. */
const RETURNS: ReadonlySet<Scene> = new Set<Scene>(["chats", "phone-chats", "phone-server-back", "phone-channel"]);

/** The picture a press leads to from the one at `index`, or null where it is already shown or never told. */
export function sceneAt({ frames }: StoryPlan, index: number, scene: Scene): number | null {
  const shows = SCENES[scene];
  if (shows(frames[index])) return null;
  const isAt = (at: number) => shows(frames[at]) && !frames[at].isPressed;
  const next = frames.findIndex((_, at) => at > index && isAt(at));
  let last = index;
  while (last >= 0 && !isAt(last)) last--;
  if (last < 0) return next < 0 ? null : next;
  if (RETURNS.has(scene)) return next < 0 || index - last <= next - index ? last : next;
  if (next >= 0) return next;
  while (last > 0 && shows(frames[last - 1])) last--;
  return last;
}

/** The position at which everything new in a picture has come in. */
export function settledAt({ frames, startOf, end }: StoryPlan, index: number): number {
  const start = startOf(index);
  return start + ((index + 1 < frames.length ? startOf(index + 1) : end) - start) * ENTER_SHARE;
}
