import { createContext, useContext } from "react";
import type { ThemeId } from "../../styles/themes";
import type { InfoId } from "./infoChats";
import type { Scene } from "./scenes";

/** What the visitor has opened over the story: one of Mqvi's own conversations, or the phone's list of them. */
export type View = InfoId | "list";
/** `story` goes on with the friend, `back` is the phone's back button, `start` is the top of the page. A scene moves the story. */
export type Target = View | "story" | "back" | "start" | Scene;

export type Chats = {
  view: View | null;
  seen: ReadonlySet<InfoId>;
  /** The story stands in the friend's conversation, so its messages are read. */
  isFriendRead: boolean;
  go: (target: Target) => void;
  /** The page's colours: the story's, or what the visitor tries on in a conversation. */
  theme: ThemeId;
  tryTheme: (theme: ThemeId) => void;
};

/** Without a provider the drawn app is only a picture: its conversations do not open. */
export const ChatsContext = createContext<Chats | null>(null);
export const useChats = () => useContext(ChatsContext);

export const infoIn = (view: View | null | undefined): InfoId | null => (view && view !== "list" ? view : null);
