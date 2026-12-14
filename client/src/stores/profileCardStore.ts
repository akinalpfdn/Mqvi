/**
 * The profile card opened from an avatar (UserAvatarButton). Held at app level and drawn by
 * ProfileCardHost, so the card outlives the surface it was opened from — a hover popup that closes,
 * a tile that moves from the grid to the strip — and only one is ever open.
 */
import { create } from "zustand";
import type { User } from "../types";

type ProfileCardTarget = {
  user: User;
  source?: HTMLElement;
  top: number;
  left: number;
};

type ProfileCardStore = {
  target: ProfileCardTarget | null;
  /** Opens the card beside the clicked avatar. */
  open: (user: User, anchor: DOMRect, source?: HTMLElement) => void;
  close: () => void;
};

export const useProfileCardStore = create<ProfileCardStore>((set) => ({
  target: null,
  open: (user, anchor, source) => set({ target: { user, source, top: anchor.top, left: anchor.right + 8 } }),
  close: () => set({ target: null }),
}));
