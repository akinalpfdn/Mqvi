/**
 * Stream focus — while a screen share is being watched on desktop, the side panels (channel list,
 * member list) can close to give the stream the width. Opt-in, a server-side preference, default
 * off; until the user decides, a one-time hint in the voice room offers it.
 *
 * Only what this closed is reopened when watching ends: a panel the user opened again meanwhile, or
 * had closed already, is left as the user has it.
 */
import { create } from "zustand";
import { usePreferencesStore } from "./preferencesStore";
import { useSidebarStore } from "./sidebarStore";
import { useUIStore } from "./uiStore";

/** Preference keys, stored with the user's other preferences on the server. */
export const STREAM_FOCUS_PREF = "stream_auto_collapse";
export const STREAM_FOCUS_HINT_DISMISSED_PREF = "stream_collapse_hint_dismissed";

type StreamFocusStore = {
  isHintVisible: boolean;
  /** Closed with ✕: not again this session, but not "never" either. */
  isHintClosedForSession: boolean;
  closedSidebar: boolean;
  closedMembers: boolean;

  /** Watching began. */
  enter: () => void;
  /** Watching ended. */
  exit: () => void;
  /** The hint's "Turn on": saves the preference and closes the panels now. */
  enableFromHint: () => void;
  /** The hint's "Don't show again". */
  dismissHintForever: () => void;
  /** The hint's ✕. */
  closeHint: () => void;
};

function isEnabled(): boolean {
  return usePreferencesStore.getState().get<boolean>(STREAM_FOCUS_PREF) === true;
}

export const useStreamFocusStore = create<StreamFocusStore>((set, get) => {
  // The member list reopened while watching is the user's again: closing it later is their choice,
  // which the end of the stream must not undo. (The channel list gets this from its own flag.)
  useUIStore.subscribe((state, prev) => {
    if (state.membersOpen && !prev.membersOpen && get().closedMembers) set({ closedMembers: false });
  });

  function collapsePanels() {
    const sidebar = useSidebarStore.getState();
    const ui = useUIStore.getState();
    const closedSidebar = sidebar.isExpanded && !sidebar.isFocusCollapsed;
    const closedMembers = ui.membersOpen;
    // Not collapseSidebar: that is the user's saved choice, and an app closed mid-stream would keep it.
    if (closedSidebar) sidebar.collapseForFocus();
    if (closedMembers) ui.toggleMembers();
    set({ closedSidebar, closedMembers });
  }

  return {
    isHintVisible: false,
    isHintClosedForSession: false,
    closedSidebar: false,
    closedMembers: false,

    enter: () => {
      if (isEnabled()) {
        collapsePanels();
        return;
      }
      const dismissed = usePreferencesStore.getState().get<boolean>(STREAM_FOCUS_HINT_DISMISSED_PREF) === true;
      if (!dismissed && !get().isHintClosedForSession) set({ isHintVisible: true });
    },

    exit: () => {
      const { closedSidebar, closedMembers } = get();
      if (closedSidebar && useSidebarStore.getState().isFocusCollapsed) useSidebarStore.getState().endFocusCollapse();
      if (closedMembers && !useUIStore.getState().membersOpen) useUIStore.getState().toggleMembers();
      set({ closedSidebar: false, closedMembers: false, isHintVisible: false });
    },

    enableFromHint: () => {
      usePreferencesStore.getState().set({ [STREAM_FOCUS_PREF]: true });
      set({ isHintVisible: false });
      collapsePanels();
    },

    dismissHintForever: () => {
      usePreferencesStore.getState().set({ [STREAM_FOCUS_HINT_DISMISSED_PREF]: true });
      set({ isHintVisible: false });
    },

    closeHint: () => set({ isHintVisible: false, isHintClosedForSession: true }),
  };
});
