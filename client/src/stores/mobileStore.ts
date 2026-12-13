/**
 * Mobile Store — Mobile UI state management.
 *
 * Only one drawer (left or right) can be open at a time.
 * Not used on desktop — components only subscribe when useIsMobile() is true.
 */

import { create } from "zustand";

export type MobileRoot = "chats" | "servers" | "friends" | "settings";

type MobileState = {
  root: MobileRoot;
  /** In-memory only. Reset with the rest of the account on sign-out. */
  dmDrafts: Record<string, string>;
  setDMDraft: (id: string, update: string | ((text: string) => string)) => void;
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
  root: "chats",
  dmDrafts: {},
  setDMDraft: (id, update) => set((state) => {
    const current = state.dmDrafts[id] ?? "";
    const next = typeof update === "function" ? update(current) : update;
    if (next === current) return state;
    const dmDrafts = { ...state.dmDrafts };
    if (next) dmDrafts[id] = next;
    else delete dmDrafts[id];
    return { dmDrafts };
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
