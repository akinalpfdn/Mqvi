/**
 * Stream focus starts when a watched share appears in the current channel with the voice room on
 * screen, and ends when it goes or the user moves to another tab; desktop only.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api/preferences", () => ({
  getPreferences: vi.fn(async () => ({ data: { data: {} } })),
  updatePreferences: vi.fn(async () => ({})),
}));

import { useStreamFocus } from "./useStreamFocus";
import { useStreamFocusStore, STREAM_FOCUS_PREF } from "../stores/streamFocusStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useSidebarStore } from "../stores/sidebarStore";
import { useVoiceStore } from "../stores/voiceStore";
import { useUIStore, type Tab } from "../stores/uiStore";
import type { VoiceState } from "../types";

function watch(isWatching: boolean) {
  act(() =>
    useVoiceStore.setState({
      currentVoiceChannelId: "vc",
      voiceStates: { vc: [{ user_id: "bob", channel_id: "vc", is_streaming: true } as VoiceState] },
      watchingScreenShares: isWatching ? { bob: true } : {},
    })
  );
}

const voiceTab: Tab = { id: "v", type: "voice", channelId: "vc", label: "Lobby" };
const textTab: Tab = { id: "t", type: "text", channelId: "c1", label: "general" };

function show(tab: Tab) {
  act(() =>
    useUIStore.setState({
      panels: { p: { id: "p", tabs: [voiceTab, textTab], activeTabId: tab.id } },
      layout: { type: "leaf", panelId: "p" },
      activePanelId: "p",
    })
  );
}

beforeEach(() => {
  show(voiceTab);
  usePreferencesStore.setState({ data: { [STREAM_FOCUS_PREF]: true }, isLoaded: true });
  useSidebarStore.setState({ isExpanded: true, isFocusCollapsed: false });
  useStreamFocusStore.setState({ isHintVisible: false, isHintClosedForSession: false, closedSidebar: false, closedMembers: false });
  watch(false);
});

/** The channel list as the user sees it: their choice, unless closed for the stream. */
function listShown(): boolean {
  const sidebar = useSidebarStore.getState();
  return sidebar.isExpanded && !sidebar.isFocusCollapsed;
}

describe("useStreamFocus", () => {
  it("should close the channel list when watching starts and reopen it when it stops", () => {
    renderHook(() => useStreamFocus(true));

    watch(true);
    expect(listShown()).toBe(false);

    watch(false);
    expect(listShown()).toBe(true);
  });

  it("should do nothing on a phone", () => {
    renderHook(() => useStreamFocus(false));

    watch(true);

    expect(listShown()).toBe(true);
  });

  it("should open the panels while the user is on another tab, and close them again back in the room", () => {
    renderHook(() => useStreamFocus(true));
    watch(true);
    expect(listShown()).toBe(false);

    show(textTab); // the share is still watched, in the background
    expect(listShown()).toBe(true);

    show(voiceTab);
    expect(listShown()).toBe(false);
  });
});
