/**
 * Mobile Store — Mobile UI state management.
 *
 * Only one drawer (left or right) can be open at a time.
 * Not used on desktop — components only subscribe when useIsMobile() is true.
 */

import { create } from "zustand";
import type { ChatMessage } from "../hooks/useChatContext";
import type { MentionSelection } from "../components/chat/MentionAutocomplete";

export function draftKey(owner: string, mode: "channel" | "dm" | "group" | "voice", id: string) {
  return JSON.stringify([owner, mode, id]);
}

type Draft = {
  /** A cleared or signed-out draft must not be edited by a previous send. */
  identity: symbol;
  text: string;
  reply: ChatMessage | null;
  mentions: MentionSelection[];
};

export type MobileRoot = "chats" | "servers" | "friends" | "settings";

type MobileState = {
  /** Unset until the phone layout restores the preference or a link selects a destination. */
  root: MobileRoot | null;
  /** In-memory only. Reset with the rest of the account on sign-out. */
  drafts: Record<string, Draft>;
  updateDraft: (key: string, change: (current: Draft) => Draft) => void;
  serverPageId: string | null;
  showRoot: (root: MobileRoot) => void;
  showServer: (serverId: string) => void;
  leftDrawerOpen: boolean;
  rightDrawerOpen: boolean;

  openLeftDrawer: () => void;
  closeLeftDrawer: () => void;
  openRightDrawer: () => void;
  closeRightDrawer: () => void;
  closeAllDrawers: () => void;
};

export const useMobileStore = create<MobileState>((set) => ({
  root: null,
  drafts: {},
  updateDraft: (key, change) => set((state) => {
    const next = change(state.drafts[key] ?? { identity: Symbol(), text: "", reply: null, mentions: [] });
    const drafts = { ...state.drafts };
    if (next.text || next.reply) drafts[key] = next;
    else delete drafts[key];
    return { drafts };
  }),
  serverPageId: null,
  showRoot: (root) => set({ root, serverPageId: null, leftDrawerOpen: false, rightDrawerOpen: false }),
  showServer: (serverPageId) => set({ root: "servers", serverPageId }),
  leftDrawerOpen: false,
  rightDrawerOpen: false,

  openLeftDrawer: () =>
    set({ leftDrawerOpen: true, rightDrawerOpen: false }),

  closeLeftDrawer: () =>
    set({ leftDrawerOpen: false }),

  openRightDrawer: () =>
    set({ rightDrawerOpen: true, leftDrawerOpen: false }),

  closeRightDrawer: () =>
    set({ rightDrawerOpen: false }),

  closeAllDrawers: () =>
    set({ leftDrawerOpen: false, rightDrawerOpen: false }),
}));
