/**
 * uiStore — VS Code-style tab management + split pane layout state.
 */

import { create } from "zustand";
import { useVoiceStore } from "./voiceStore";
import { useMessageStore } from "./messageStore";
import { useReadStateStore } from "./readStateStore";
import { isChatEntering } from "./shared/chatEntrance";
import { isAppInForeground } from "./appFocusStore";

// ──────────────────────────────────
// Types
// ──────────────────────────────────

export type FriendsTab = "online" | "all" | "pending" | "add";
export type TabType = "text" | "voice" | "screen" | "dm" | "group" | "friends" | "p2p" | "guide" | "discovery";

/** Server info for multi-server tab disambiguation. Not needed for DM/friends/p2p. */
export type TabServerInfo = {
  serverId: string;
  serverName: string;
  serverIconUrl: string | null;
};

export type Tab = {
  id: string;
  channelId: string;
  type: TabType;
  label: string;
  /** Required for text/voice tabs, undefined for DM/friends/p2p */
  serverInfo?: TabServerInfo;
  hasUnread?: boolean;
  /** When it was last opened or switched to; the tab cap drops the lowest first. */
  lastUsed?: number;
};

export type Panel = {
  id: string;
  tabs: Tab[];
  activeTabId: string | null;
};

export type SplitDirection = "horizontal" | "vertical";

export type LayoutNode =
  | { type: "leaf"; panelId: string }
  | {
      type: "split";
      direction: SplitDirection;
      children: [LayoutNode, LayoutNode];
      ratio: number;
    };

// ──────────────────────────────────
// Store interface
// ──────────────────────────────────

type UIState = {
  panels: Record<string, Panel>;
  layout: LayoutNode;
  activePanelId: string;
  membersOpen: boolean;
  quickSwitcherOpen: boolean;
  discoveryOpen: boolean;
  /**
   * Touch devices on the phone layout: one conversation at a time. Opening a channel or DM drops
   * the one before; call tabs (voice, screen, p2p) stay, reached through the ongoing-call bar.
   * Without this the tabs, which a phone cannot see or close, piled up and every reconnect
   * refetched all of them. Everywhere else MAX_CONVERSATION_TABS bounds the row instead.
   */
  singleConversation: boolean;
  /** A portrait tablet renders only the focused panel, but keeps its landscape tabs. */
  preserveTabletTabs: boolean;
  setSingleConversation: (on: boolean, preserveTabletTabs?: boolean) => void;
  backFromMobileTab: (expectedId: string) => void;

  /**
   * Puts back the tabs and split layout saved before a restart. Only channel and DM tabs that
   * `canOpen` accepts come back; panels left empty collapse out of the layout.
   */
  restoreLayout: (
    saved: { panels: Record<string, Panel>; layout: LayoutNode; activePanelId: string },
    canOpen: (tab: Tab) => boolean
  ) => void;

  // The single Friends tab can be targeted from the sidebar even when already open.
  friendsTab: FriendsTab;
  setFriendsTab: (tab: FriendsTab) => void;

  // Tab actions
  openTab: (channelId: string, type: TabType, label: string, serverInfo?: TabServerInfo, mode?: "backgroundVoice") => void;
  closeTab: (panelId: string, tabId: string) => void;
  setActiveTab: (panelId: string, tabId: string) => void;

  // Voice-tab sync
  closeVoiceTabs: (channelId: string) => void;

  // Permission-based tab cleanup (text channels only)
  closeTextTabByChannel: (channelId: string) => void;

  // Close all tabs that belong to a given server (on leave / kick / delete)
  closeTabsForServer: (serverId: string) => void;

  // Split actions
  splitPanel: (panelId: string, direction: SplitDirection, tabId: string, position?: "before" | "after", fromPanelId?: string) => void;
  moveTab: (fromPanelId: string, toPanelId: string, tabId: string) => void;
  setSplitRatio: (path: number[], ratio: number) => void;

  // Panel focus
  setActivePanel: (panelId: string) => void;

  // Members
  toggleMembers: () => void;

  closeDMTab: (channelId: string) => void;

  // Tab label sync (WS channel_update)
  updateTabLabel: (channelId: string, newLabel: string) => void;

  // Quick Switcher (Ctrl+K)
  toggleQuickSwitcher: () => void;
  closeQuickSwitcher: () => void;

  // Discovery (public server directory) overlay
  openDiscovery: () => void;
  closeDiscovery: () => void;
};

// ──────────────────────────────────
// Helpers
// ──────────────────────────────────

let panelIdCounter = 0;
function nextPanelId(): string {
  panelIdCounter += 1;
  return `panel-${panelIdCounter}`;
}

let tabIdCounter = 0;
function nextTabId(): string {
  tabIdCounter += 1;
  return `tab-${tabIdCounter}`;
}

let useCounter = 0;
function nextUse(): number {
  useCounter += 1;
  return useCounter;
}

/**
 * Most conversation tabs kept open at once, anywhere. Past it the one looked at longest ago goes
 * (never one on screen): every open conversation is refetched on each reconnect, so an unbounded
 * row made reconnects cost more the longer the app ran. Call tabs are not counted.
 */
export const MAX_CONVERSATION_TABS = 10;

/** Tabs that stand for a call in progress; closing one leaves the call. */
export const CALL_TAB_TYPES: readonly TabType[] = ["voice", "screen", "p2p"];

/** Tabs a restart can bring back. A voice, screen or call tab stands for a join a restart does not make. */
export const RESTORABLE_TAB_TYPES: readonly TabType[] = ["text", "dm"];

/** A text channel or DM the user currently has open in a tab. */
export type OpenConversation = {
  channelId: string;
  type: "text" | "dm";
  /** Present for text channels, absent for DMs. */
  serverId?: string;
  /** Active tab of its panel — visible now, rather than sitting behind a tab bar. */
  isOnScreen: boolean;
};

/**
 * Every conversation with message history that is open across all panels.
 *
 * The single source of truth for "what has to be refilled". Anything that clears the message
 * caches must refill from this list, not from `selectedChannelId` / `selectedDMId`: those hold one
 * value each, while split view keeps several conversations mounted at once, and a mounted view
 * whose channelId did not change has no effect left to re-run.
 *
 * Safe to use in place of the selection: every path that selects a channel or DM also opens a tab
 * for it (ChannelTree, QuickSwitcher, DMSection, FriendsView, FriendsSection, DMProfileCard), so
 * tabs are a superset of the selection.
 */
export function getOpenConversations(): OpenConversation[] {
  const { panels, activePanelId, singleConversation } = useUIStore.getState();
  const open: OpenConversation[] = [];

  for (const panel of Object.values(panels)) {
    for (const tab of panel.tabs) {
      if (tab.type !== "text" && tab.type !== "dm") continue;
      open.push({
        channelId: tab.channelId,
        type: tab.type,
        serverId: tab.serverInfo?.serverId,
        isOnScreen: tab.id === panel.activeTabId && (!singleConversation || panel.id === activePanelId),
      });
    }
  }

  return open;
}

/** A channel can be open in more than one place. */
export function isConversationOnScreen(type: OpenConversation["type"], channelId: string): boolean {
  return getOpenConversations().some((tab) => tab.type === type && tab.channelId === channelId && tab.isOnScreen);
}

/** Find a channel across all panels (enforces single-open rule). */
function findTabAcrossPanels(
  panels: Record<string, Panel>,
  channelId: string
): { panelId: string; tabId: string } | null {
  for (const [panelId, panel] of Object.entries(panels)) {
    const tab = panel.tabs.find((t) => t.channelId === channelId);
    if (tab) return { panelId, tabId: tab.id };
  }
  return null;
}

type TabLayout = { panels: Record<string, Panel>; layout: LayoutNode; activePanelId: string };

/**
 * The layout without the tabs `drop` picks. A panel whose active tab went shows its last remaining
 * one; panels left empty leave the layout, except the last one. Callers never pick a call tab, so
 * no voice leave can follow from it.
 */
function withoutTabs(state: TabLayout, drop: (tab: Tab) => boolean): TabLayout {
  const panels: Record<string, Panel> = {};
  let layout = state.layout;
  for (const [id, panel] of Object.entries(state.panels)) {
    const tabs = panel.tabs.filter((t) => !drop(t));
    if (tabs.length === panel.tabs.length) {
      panels[id] = panel;
      continue;
    }
    const activeTabId = tabs.some((t) => t.id === panel.activeTabId) ? panel.activeTabId : tabs[tabs.length - 1]?.id ?? null;
    panels[id] = { ...panel, tabs, activeTabId };
  }
  for (const [id, panel] of Object.entries(panels)) {
    if (panel.tabs.length > 0 || Object.keys(panels).length <= 1) continue;
    const next = removeLeafFromLayout(layout, id);
    if (!next) continue;
    layout = next;
    delete panels[id];
  }
  const activePanelId = panels[state.activePanelId] ? state.activePanelId : Object.keys(panels)[0];
  return { panels, layout, activePanelId };
}

function phoneReturnTab(tabs: Tab[], tablet: boolean, fromCall: boolean): string | null {
  if (tablet && !fromCall) return null;
  const conversations = tabs.filter((tab) => !CALL_TAB_TYPES.includes(tab.type));
  return conversations.sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))[0]?.id ?? null;
}

/** Every conversation tab but `keepTabId` removed; call tabs stay. */
function keepOneConversation(state: TabLayout, keepTabId: string | null): TabLayout {
  return withoutTabs(state, (t) => t.id !== keepTabId && !CALL_TAB_TYPES.includes(t.type));
}

/** At most MAX_CONVERSATION_TABS conversation tabs: the least recently used ones not on screen go. */
function capConversations(state: TabLayout): TabLayout {
  const panels = Object.values(state.panels);
  const onScreen = new Set(panels.map((p) => p.activeTabId));
  const conversations = panels.flatMap((p) => p.tabs).filter((t) => !CALL_TAB_TYPES.includes(t.type));
  const excess = conversations.length - MAX_CONVERSATION_TABS;
  if (excess <= 0) return state;
  const dropped = new Set(
    conversations
      .filter((t) => !onScreen.has(t.id))
      .sort((a, b) => (a.lastUsed ?? 0) - (b.lastUsed ?? 0))
      .slice(0, excess)
      .map((t) => t.id)
  );
  return withoutTabs(state, (t) => dropped.has(t.id));
}

/** The panel with `tabId` on screen and marked as just used. */
function markUsed(panel: Panel, tabId: string): Panel {
  return { ...panel, activeTabId: tabId, tabs: panel.tabs.map((t) => (t.id === tabId ? { ...t, lastUsed: nextUse() } : t)) };
}

/** The conversation a phone keeps when it switches to one at a time: what is on screen, else the newest. */
function conversationToKeep(state: TabLayout): string | null {
  const panel = state.panels[state.activePanelId];
  if (!panel) return null;
  const conversations = panel.tabs.filter((t) => !CALL_TAB_TYPES.includes(t.type));
  const onScreen = conversations.find((t) => t.id === panel.activeTabId);
  return (onScreen ?? conversations[conversations.length - 1])?.id ?? null;
}

/** Remove a leaf from layout tree; sibling promotes up when parent split becomes unnecessary. */
function removeLeafFromLayout(
  node: LayoutNode,
  panelId: string
): LayoutNode | null {
  if (node.type === "leaf") {
    return node.panelId === panelId ? null : node;
  }

  const left = removeLeafFromLayout(node.children[0], panelId);
  const right = removeLeafFromLayout(node.children[1], panelId);

  if (left === null && right === null) return null;
  if (left === null) return right;
  if (right === null) return left;

  return { ...node, children: [left, right] };
}

/** Update split ratio at a given tree path. */
function updateRatioAtPath(
  node: LayoutNode,
  path: number[],
  ratio: number
): LayoutNode {
  if (path.length === 0 && node.type === "split") {
    return { ...node, ratio };
  }

  if (node.type === "split" && path.length > 0) {
    const [head, ...rest] = path;
    const newChildren: [LayoutNode, LayoutNode] = [...node.children];
    newChildren[head] = updateRatioAtPath(newChildren[head], rest, ratio);
    return { ...node, children: newChildren };
  }

  return node;
}

/**
 * Trigger voice leave when a voice/screen tab is closed.
 * Called AFTER state update to avoid recursion: tab is already gone
 * when voice leave fires, so closeVoiceTabs becomes a no-op.
 */
function triggerVoiceLeaveIfNeeded(closingTab: Tab | undefined): void {
  if (!closingTab) return;
  if (closingTab.type !== "voice" && closingTab.type !== "screen") return;

  const vs = useVoiceStore.getState();
  if (vs.currentVoiceChannelId === closingTab.channelId && vs._onLeaveCallback) {
    vs._onLeaveCallback("tab_closed");
  }
}

// ──────────────────────────────────
// Default state
// ──────────────────────────────────

const defaultPanelId = nextPanelId();

const defaultPanel: Panel = {
  id: defaultPanelId,
  tabs: [],
  activeTabId: null,
};

// ──────────────────────────────────
// Store
// ──────────────────────────────────

export const useUIStore = create<UIState>((set, get) => ({
  panels: { [defaultPanelId]: defaultPanel },
  layout: { type: "leaf", panelId: defaultPanelId },
  activePanelId: defaultPanelId,
  membersOpen: true,
  quickSwitcherOpen: false,
  discoveryOpen: false,
  friendsTab: "online",
  setFriendsTab: (friendsTab) => set({ friendsTab }),
  singleConversation: false,
  preserveTabletTabs: false,

  setSingleConversation(on, preserveTabletTabs = false) {
    if (get().singleConversation === on && get().preserveTabletTabs === preserveTabletTabs) return;
    set({ singleConversation: on, preserveTabletTabs });
    if (on && !preserveTabletTabs) set(keepOneConversation(get(), conversationToKeep(get())));
  },

  backFromMobileTab(expectedId) {
    const state = get();
    const panel = state.panels[state.activePanelId];
    if (!state.singleConversation || panel?.activeTabId !== expectedId) return;
    // A call remains reachable from OngoingCallBar. Closing its tab would hang up.
    const tabs = panel.tabs.filter((t) => t.id !== expectedId || CALL_TAB_TYPES.includes(t.type));
    const activeTabId = phoneReturnTab(tabs, state.preserveTabletTabs, tabs.length === panel.tabs.length);
    set({ panels: { ...state.panels, [panel.id]: { ...panel, tabs, activeTabId } } });
  },

  restoreLayout(saved, canOpen) {
    // Fresh ids: the saved ones come from a previous run's counters and would collide with the
    // next panel or tab this run creates.
    const panelIds = new Map<string, string>();
    const panels: Record<string, Panel> = {};
    // The saved use marks come from the last run's counter: this run counts on from above them, or
    // every tab opened now would look older than the restored ones and be the first the cap drops.
    for (const panel of Object.values(saved.panels)) {
      for (const t of panel.tabs) useCounter = Math.max(useCounter, t.lastUsed ?? 0);
    }
    for (const [savedId, panel] of Object.entries(saved.panels)) {
      const activeChannel = panel.tabs.find((t) => t.id === panel.activeTabId)?.channelId;
      const tabs = panel.tabs
        .filter((t) => RESTORABLE_TAB_TYPES.includes(t.type) && canOpen(t))
        .map((t) => ({ ...t, id: nextTabId(), hasUnread: false, lastUsed: t.lastUsed ?? nextUse() }));
      if (tabs.length === 0) continue;
      const id = nextPanelId();
      panelIds.set(savedId, id);
      panels[id] = { id, tabs, activeTabId: (tabs.find((t) => t.channelId === activeChannel) ?? tabs[0]).id };
    }

    const remap = (node: LayoutNode): LayoutNode | null => {
      if (node.type === "leaf") {
        const id = panelIds.get(node.panelId);
        return id ? { type: "leaf", panelId: id } : null;
      }
      const first = remap(node.children[0]);
      const second = remap(node.children[1]);
      if (first && second) return { ...node, children: [first, second] };
      return first ?? second;
    };
    const layout = remap(saved.layout);
    if (!layout) return; // nothing left to open: keep the empty start

    const inLayout = new Set<string>();
    const collect = (node: LayoutNode) => {
      if (node.type === "leaf") inLayout.add(node.panelId);
      else node.children.forEach(collect);
    };
    collect(layout);
    const kept = Object.fromEntries(Object.entries(panels).filter(([id]) => inLayout.has(id)));
    const activePanel = panelIds.get(saved.activePanelId);
    const restored: TabLayout = {
      panels: kept,
      layout,
      activePanelId: activePanel && inLayout.has(activePanel) ? activePanel : [...inLayout][0],
    };
    set(get().singleConversation && !get().preserveTabletTabs ? keepOneConversation(restored, conversationToKeep(restored)) : capConversations(restored));
  },

  openTab(channelId, type, label, serverInfo, mode) {
    const state = get();
    const background = state.singleConversation && type === "voice" && mode === "backgroundVoice";

    // Channel already open — focus it
    const existing = findTabAcrossPanels(state.panels, channelId);
    if (existing) {
      if (background) return;
      const focused: TabLayout = {
        layout: state.layout,
        activePanelId: existing.panelId,
        panels: {
          ...state.panels,
          [existing.panelId]: markUsed(state.panels[existing.panelId], existing.tabId),
        },
      };
      set(state.singleConversation && !state.preserveTabletTabs && !CALL_TAB_TYPES.includes(type) ? keepOneConversation(focused, existing.tabId) : focused);
      return;
    }

    // Open new tab in active panel
    const panel = state.panels[state.activePanelId];
    if (!panel) return;

    const newTab: Tab = {
      id: nextTabId(),
      channelId,
      type,
      label,
      serverInfo,
      lastUsed: nextUse(),
    };

    const opened: TabLayout = {
      layout: state.layout,
      activePanelId: state.activePanelId,
      panels: {
        ...state.panels,
        [panel.id]: {
          ...panel,
          tabs: [...panel.tabs, newTab],
          activeTabId: background ? panel.activeTabId : newTab.id,
        },
      },
    };
    if (CALL_TAB_TYPES.includes(type)) set(opened);
    else set(state.singleConversation && !state.preserveTabletTabs ? keepOneConversation(opened, newTab.id) : capConversations(opened));
  },

  closeTab(panelId, tabId) {
    const state = get();
    const panel = state.panels[panelId];
    if (!panel) return;

    // Save closing tab info for voice/screen sync
    const closingTab = panel.tabs.find((t) => t.id === tabId);

    const newTabs = panel.tabs.filter((t) => t.id !== tabId);

    // Last tab closed — remove panel
    if (newTabs.length === 0) {
      // Keep the last panel alive (empty)
      const panelCount = Object.keys(state.panels).length;
      if (panelCount <= 1) {
        set({
          panels: {
            [panelId]: { ...panel, tabs: [], activeTabId: null },
          },
        });
        // Voice leave after state update
        triggerVoiceLeaveIfNeeded(closingTab);
        return;
      }

      // Remove panel from layout
      const newLayout = removeLeafFromLayout(state.layout, panelId);
      const newPanels = { ...state.panels };
      delete newPanels[panelId];

      // Switch to first remaining panel if active was removed
      const newActivePanelId =
        state.activePanelId === panelId
          ? Object.keys(newPanels)[0]
          : state.activePanelId;

      set({
        panels: newPanels,
        layout: newLayout ?? { type: "leaf", panelId: newActivePanelId },
        activePanelId: newActivePanelId,
      });
      // Trigger voice leave after state update
      triggerVoiceLeaveIfNeeded(closingTab);
      return;
    }

    // Other tabs remain — update active tab
    const newActiveTabId =
      panel.activeTabId === tabId
        ? state.singleConversation
          ? phoneReturnTab(newTabs, state.preserveTabletTabs, !!closingTab && CALL_TAB_TYPES.includes(closingTab.type))
          : newTabs[0]?.id ?? null
        : panel.activeTabId;

    set({
      panels: {
        ...state.panels,
        [panelId]: {
          ...panel,
          tabs: newTabs,
          activeTabId: newActiveTabId,
        },
      },
    });
    // Voice leave after state update
    triggerVoiceLeaveIfNeeded(closingTab);
  },

  closeVoiceTabs(channelId) {
    // Close voice/screen tabs after voice leave. No recursion risk:
    // currentVoiceChannelId is already null, so triggerVoiceLeaveIfNeeded is a no-op.
    const state = get();

    // Find all voice/screen tabs across panels
    const tabsToClose: { panelId: string; tabId: string }[] = [];
    for (const [pId, panel] of Object.entries(state.panels)) {
      for (const tab of panel.tabs) {
        if (
          (tab.type === "voice" || tab.type === "screen") &&
          tab.channelId === channelId
        ) {
          tabsToClose.push({ panelId: pId, tabId: tab.id });
        }
      }
    }

    // Close each (state updates per call)
    for (const { panelId: pId, tabId: tId } of tabsToClose) {
      get().closeTab(pId, tId);
    }
  },

  setActiveTab(panelId, tabId) {
    const state = get();
    const panel = state.panels[panelId];
    if (!panel) return;

    set({
      activePanelId: panelId,
      panels: {
        ...state.panels,
        [panelId]: markUsed(panel, tabId),
      },
    });

    // Mark-as-read when switching to a text tab — sidebar-selection isn't the
    // only path into a channel; tab-switching needs to clear the unread badge too.
    const tab = panel.tabs.find((t) => t.id === tabId);
    if (!state.singleConversation && tab?.type === "text" && isAppInForeground() && !isChatEntering(tab.channelId)) {
      const messages = useMessageStore.getState().messagesByChannel[tab.channelId];
      if (messages && messages.length > 0) {
        useReadStateStore.getState().markAsRead(tab.channelId, messages[messages.length - 1].id);
      } else {
        useReadStateStore.getState().clearUnread(tab.channelId);
      }
    }
  },

  splitPanel(panelId, direction, tabId, position = "after", fromPanelId?) {
    const state = get();
    const targetPanel = state.panels[panelId];
    if (!targetPanel) return;

    // Tab can come from target panel (same-panel split) or another panel (cross-panel)
    const actualFromId = fromPanelId ?? panelId;
    const fromPanel = state.panels[actualFromId];
    if (!fromPanel) return;

    const tab = fromPanel.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    // Remove tab from source panel
    const remainingTabs = fromPanel.tabs.filter((t) => t.id !== tabId);
    const fromActiveTabId =
      fromPanel.activeTabId === tabId
        ? remainingTabs[0]?.id ?? null
        : fromPanel.activeTabId;

    // Create new panel for the dragged tab
    const newPanelId = nextPanelId();
    const newPanel: Panel = {
      id: newPanelId,
      tabs: [tab],
      activeTabId: tab.id,
    };

    // Replace target leaf with split node
    function insertSplit(node: LayoutNode): LayoutNode {
      if (node.type === "leaf" && node.panelId === panelId) {
        const first: LayoutNode = position === "before"
          ? { type: "leaf", panelId: newPanelId }
          : { type: "leaf", panelId };
        const second: LayoutNode = position === "before"
          ? { type: "leaf", panelId }
          : { type: "leaf", panelId: newPanelId };
        return {
          type: "split",
          direction,
          children: [first, second],
          ratio: 0.5,
        };
      }
      if (node.type === "split") {
        return {
          ...node,
          children: [
            insertSplit(node.children[0]),
            insertSplit(node.children[1]),
          ],
        };
      }
      return node;
    }

    const newPanels = { ...state.panels };
    let newLayout = insertSplit(state.layout);

    // Source panel: remove tab (or remove entire panel if empty)
    if (remainingTabs.length === 0 && actualFromId !== panelId) {
      // Source panel becomes empty — remove it from layout
      delete newPanels[actualFromId];
      newLayout = removeLeafFromLayout(newLayout, actualFromId) ?? newLayout;
    } else {
      newPanels[actualFromId] = {
        ...fromPanel,
        tabs: remainingTabs,
        activeTabId: fromActiveTabId,
      };
    }

    newPanels[newPanelId] = newPanel;

    set({
      panels: newPanels,
      layout: newLayout,
      activePanelId: newPanelId,
    });
  },

  moveTab(fromPanelId, toPanelId, tabId) {
    const state = get();
    const fromPanel = state.panels[fromPanelId];
    const toPanel = state.panels[toPanelId];
    if (!fromPanel || !toPanel) return;

    const tab = fromPanel.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    // Remove from source panel
    const fromTabs = fromPanel.tabs.filter((t) => t.id !== tabId);
    const fromActiveTabId =
      fromPanel.activeTabId === tabId
        ? fromTabs[0]?.id ?? null
        : fromPanel.activeTabId;

    const newPanels = { ...state.panels };

    // Source panel empty — remove it
    if (fromTabs.length === 0 && Object.keys(newPanels).length > 1) {
      const newLayout = removeLeafFromLayout(state.layout, fromPanelId);
      delete newPanels[fromPanelId];
      newPanels[toPanelId] = {
        ...toPanel,
        tabs: [...toPanel.tabs, tab],
        activeTabId: tab.id,
      };

      set({
        panels: newPanels,
        layout: newLayout ?? { type: "leaf", panelId: toPanelId },
        activePanelId: toPanelId,
      });
      return;
    }

    // Normal move
    newPanels[fromPanelId] = {
      ...fromPanel,
      tabs: fromTabs,
      activeTabId: fromActiveTabId,
    };
    newPanels[toPanelId] = {
      ...toPanel,
      tabs: [...toPanel.tabs, tab],
      activeTabId: tab.id,
    };

    set({
      panels: newPanels,
      activePanelId: toPanelId,
    });
  },

  setSplitRatio(path, ratio) {
    const clamped = Math.max(0.15, Math.min(0.85, ratio));
    set((state) => ({
      layout: updateRatioAtPath(state.layout, path, clamped),
    }));
  },

  setActivePanel(panelId) {
    set({ activePanelId: panelId });
  },

  toggleMembers() {
    set((state) => ({ membersOpen: !state.membersOpen }));
  },

  updateTabLabel(channelId, newLabel) {
    const state = get();
    let changed = false;
    const newPanels = { ...state.panels };

    for (const [panelId, panel] of Object.entries(newPanels)) {
      const idx = panel.tabs.findIndex((t) => t.channelId === channelId);
      if (idx !== -1 && panel.tabs[idx].label !== newLabel) {
        const newTabs = [...panel.tabs];
        newTabs[idx] = { ...newTabs[idx], label: newLabel };
        newPanels[panelId] = { ...panel, tabs: newTabs };
        changed = true;
      }
    }

    if (changed) set({ panels: newPanels });
  },

  toggleQuickSwitcher() {
    set((state) => ({ quickSwitcherOpen: !state.quickSwitcherOpen }));
  },

  closeQuickSwitcher() {
    set({ quickSwitcherOpen: false });
  },

  openDiscovery() {
    set({ discoveryOpen: true });
  },

  closeDiscovery() {
    set({ discoveryOpen: false });
  },

  closeTextTabByChannel(channelId) {
    const state = get();
    const found = findTabAcrossPanels(state.panels, channelId);
    if (!found) return;

    const panel = state.panels[found.panelId];
    const tab = panel.tabs.find((t) => t.id === found.tabId);
    // Only close text tabs — voice tabs stay open (user may still be in voice)
    if (!tab || tab.type !== "text") return;

    get().closeTab(found.panelId, found.tabId);
  },

  closeDMTab(channelId: string) {
    const state = get();
    const found = findTabAcrossPanels(state.panels, channelId);
    if (!found) return;

    const panel = state.panels[found.panelId];
    const tab = panel.tabs.find((t) => t.id === found.tabId);
    if (!tab || tab.type !== "dm") return;

    get().closeTab(found.panelId, found.tabId);
  },

  closeTabsForServer(serverId: string) {
    // Collect every tab scoped to this server first, then close them one-by-one.
    // closeTab mutates the panel state, so we cannot iterate and close inline.
    const state = get();
    const tabsToClose: { panelId: string; tabId: string }[] = [];
    for (const [pId, panel] of Object.entries(state.panels)) {
      for (const tab of panel.tabs) {
        if (tab.serverInfo?.serverId === serverId) {
          tabsToClose.push({ panelId: pId, tabId: tab.id });
        }
      }
    }
    for (const { panelId, tabId } of tabsToClose) {
      get().closeTab(panelId, tabId);
    }
  },
}));
