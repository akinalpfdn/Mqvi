/**
 * Sidebar Store — Left sidebar expand/collapse state.
 *
 * Two modes:
 * - Expanded (240px): Full tree view — Header + ChannelTree + UserBar
 * - Collapsed (52px): Server icon + badges only
 *
 * Section keys: "friends", "dms", "server", "cat:{categoryId}"
 * Missing keys default to expanded (true).
 * State is persisted to both localStorage (immediate) and server preferences (durable).
 */

import { create } from "zustand";
import { usePreferencesStore } from "./preferencesStore";

const SIDEBAR_STORAGE_KEY = "mqvi_sidebar";

type PersistedSidebar = {
  isExpanded: boolean;
  expandedSections: Record<string, boolean>;
};

function loadPersistedSidebar(): PersistedSidebar {
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedSidebar>;
      return {
        isExpanded: typeof parsed.isExpanded === "boolean" ? parsed.isExpanded : true,
        expandedSections:
          parsed.expandedSections && typeof parsed.expandedSections === "object"
            ? parsed.expandedSections
            : { friends: true, dms: true, server: true },
      };
    }
  } catch {
    /* parse error — use defaults */
  }
  return {
    isExpanded: true,
    expandedSections: { friends: true, dms: true, server: true },
  };
}

function persistSidebar(state: PersistedSidebar): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* localStorage full or inaccessible */
  }
}

/** Sync sidebar sections to server preferences */
function syncToServer(sections: Record<string, boolean>, isExpanded: boolean): void {
  usePreferencesStore.getState().set({
    sidebar_sections: sections,
    sidebar_expanded: isExpanded,
  });
}

// ──────────────────────────────────
// Store types
// ──────────────────────────────────

type SidebarState = {
  /** The user's choice, persisted. true = 240px, false = 52px */
  isExpanded: boolean;
  /**
   * Closed for stream focus, on top of the user's choice and never persisted: an app closed while
   * watching must not come back, or open on another device, with the list closed.
   */
  isFocusCollapsed: boolean;
  /** The desktop sidebar is open on its friends tab. Said by the sidebar, never persisted here. */
  showsFriends: boolean;
  /** Section expand/collapse states. Missing key = expanded (true). */
  expandedSections: Record<string, boolean>;

  // ─── Actions ───
  toggleSidebar: () => void;
  expandSidebar: () => void;
  collapseSidebar: () => void;
  collapseForFocus: () => void;
  endFocusCollapse: () => void;
  toggleSection: (sectionKey: string) => void;
  expandSection: (sectionKey: string) => void;
  isSectionExpanded: (sectionKey: string) => boolean;
  /** Apply sidebar state from server preferences (no re-sync to server) */
  applyFromServer: (sections: Record<string, boolean>, isExpanded?: boolean) => void;
};

// ──────────────────────────────────
// Store
// ──────────────────────────────────

const initial = loadPersistedSidebar();

export const useSidebarStore = create<SidebarState>((set, get) => ({
  isExpanded: initial.isExpanded,
  isFocusCollapsed: false,
  showsFriends: false,
  expandedSections: initial.expandedSections,

  toggleSidebar: () => {
    set((state) => {
      // Shown closed for a stream: the user's toggle opens it, their own choice is already "open".
      if (state.isFocusCollapsed) return { isFocusCollapsed: false };
      const next = !state.isExpanded;
      persistSidebar({ isExpanded: next, expandedSections: state.expandedSections });
      syncToServer(state.expandedSections, next);
      return { isExpanded: next };
    });
  },

  expandSidebar: () => {
    set((state) => {
      if (state.isExpanded) return state.isFocusCollapsed ? { isFocusCollapsed: false } : state;
      persistSidebar({ isExpanded: true, expandedSections: state.expandedSections });
      syncToServer(state.expandedSections, true);
      return { isExpanded: true, isFocusCollapsed: false };
    });
  },

  collapseForFocus: () => set({ isFocusCollapsed: true }),

  endFocusCollapse: () => set({ isFocusCollapsed: false }),

  collapseSidebar: () => {
    set((state) => {
      if (!state.isExpanded) return state;
      persistSidebar({ isExpanded: false, expandedSections: state.expandedSections });
      syncToServer(state.expandedSections, false);
      return { isExpanded: false };
    });
  },

  toggleSection: (sectionKey) => {
    set((state) => {
      const current = state.expandedSections[sectionKey] ?? true;
      const next = {
        ...state.expandedSections,
        [sectionKey]: !current,
      };
      persistSidebar({ isExpanded: state.isExpanded, expandedSections: next });
      syncToServer(next, state.isExpanded);
      return { expandedSections: next };
    });
  },

  expandSection: (sectionKey) => {
    set((state) => {
      if (state.expandedSections[sectionKey]) return state;
      const next = {
        ...state.expandedSections,
        [sectionKey]: true,
      };
      persistSidebar({ isExpanded: state.isExpanded, expandedSections: next });
      syncToServer(next, state.isExpanded);
      return { expandedSections: next };
    });
  },

  isSectionExpanded: (sectionKey) => {
    return get().expandedSections[sectionKey] ?? true;
  },

  applyFromServer: (sections, isExpanded?: boolean) => {
    const merged = { ...get().expandedSections, ...sections };
    const expanded = typeof isExpanded === "boolean" ? isExpanded : get().isExpanded;
    persistSidebar({ isExpanded: expanded, expandedSections: merged });
    set({ expandedSections: merged, isExpanded: expanded });
  },
}));
