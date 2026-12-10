/**
 * Stream focus starts when a watched share appears in the current channel and ends when it goes,
 * on desktop only.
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

beforeEach(() => {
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
});
