/**
 * While a stream is watched on desktop the side panels close if the user opted in, and only what
 * was closed for the stream opens again afterwards. Until the user decides, a hint offers it once.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../api/preferences", () => ({
  getPreferences: vi.fn(async () => ({ data: { data: {} } })),
  updatePreferences: vi.fn(async () => ({})),
}));

import { useStreamFocusStore, STREAM_FOCUS_PREF, STREAM_FOCUS_HINT_DISMISSED_PREF } from "./streamFocusStore";
import { usePreferencesStore } from "./preferencesStore";
import { useSidebarStore } from "./sidebarStore";
import { useUIStore } from "./uiStore";

/** What the user sees. */
function panels() {
  const sidebar = useSidebarStore.getState();
  return { sidebar: sidebar.isExpanded && !sidebar.isFocusCollapsed, members: useUIStore.getState().membersOpen };
}

beforeEach(() => {
  usePreferencesStore.setState({ data: {}, isLoaded: true });
  useSidebarStore.setState({ isExpanded: true, isFocusCollapsed: false });
  useUIStore.setState({ membersOpen: true });
  useStreamFocusStore.setState({ isHintVisible: false, isHintClosedForSession: false, closedSidebar: false, closedMembers: false });
});

describe("stream focus, not turned on", () => {
  it("should offer it once and leave the panels alone", () => {
    useStreamFocusStore.getState().enter();

    expect(useStreamFocusStore.getState().isHintVisible).toBe(true);
    expect(panels()).toEqual({ sidebar: true, members: true });
  });

  it("should turn it on from the hint and close the panels at once", () => {
    useStreamFocusStore.getState().enter();
    useStreamFocusStore.getState().enableFromHint();

    expect(usePreferencesStore.getState().data[STREAM_FOCUS_PREF]).toBe(true);
    expect(panels()).toEqual({ sidebar: false, members: false });
    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);
  });

  it("should never offer it again after \"don't show again\"", () => {
    useStreamFocusStore.getState().enter();
    useStreamFocusStore.getState().dismissHintForever();
    useStreamFocusStore.getState().exit();
    useStreamFocusStore.setState({ isHintClosedForSession: false }); // a new session

    useStreamFocusStore.getState().enter();

    expect(usePreferencesStore.getState().data[STREAM_FOCUS_HINT_DISMISSED_PREF]).toBe(true);
    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);
  });

  it("should not offer it again this session after it is closed", () => {
    useStreamFocusStore.getState().enter();
    useStreamFocusStore.getState().closeHint();
    useStreamFocusStore.getState().exit();

    useStreamFocusStore.getState().enter();

    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);
    expect(usePreferencesStore.getState().data[STREAM_FOCUS_HINT_DISMISSED_PREF]).toBeUndefined();
  });
});

describe("stream focus, turned on", () => {
  beforeEach(() => {
    usePreferencesStore.setState({ data: { [STREAM_FOCUS_PREF]: true }, isLoaded: true });
  });

  it("should close both panels while watching and open them again after", () => {
    useStreamFocusStore.getState().enter();
    expect(panels()).toEqual({ sidebar: false, members: false });
    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);

    useStreamFocusStore.getState().exit();
    expect(panels()).toEqual({ sidebar: true, members: true });
  });

  it("should not open a panel that was already closed before watching", () => {
    useUIStore.setState({ membersOpen: false });

    useStreamFocusStore.getState().enter();
    useStreamFocusStore.getState().exit();

    expect(panels()).toEqual({ sidebar: true, members: false });
  });

  it("should not save the closed channel list as the user's choice", () => {
    useStreamFocusStore.getState().enter();

    // An app closed now, mid-stream, comes back with the list as the user left it.
    expect(useSidebarStore.getState().isExpanded).toBe(true);
    expect(usePreferencesStore.getState().data.sidebar_expanded).toBeUndefined();
    expect(JSON.parse(localStorage.getItem("mqvi_sidebar") ?? "{}").isExpanded).not.toBe(false);
  });

  it("should not reopen a member list the user opened and closed again while watching", () => {
    useStreamFocusStore.getState().enter();
    useUIStore.getState().toggleMembers(); // opened
    useUIStore.getState().toggleMembers(); // and closed by the user

    useStreamFocusStore.getState().exit();

    expect(panels().members).toBe(false);
  });

  it("should not reopen a channel list the user opened and closed again while watching", () => {
    useStreamFocusStore.getState().enter();
    useSidebarStore.getState().expandSidebar();
    useSidebarStore.getState().collapseSidebar();

    useStreamFocusStore.getState().exit();

    expect(panels().sidebar).toBe(false);
  });

  it("should leave a panel the user opened again while watching as it is", () => {
    useStreamFocusStore.getState().enter();
    useSidebarStore.getState().expandSidebar(); // the user wants the channel list back

    useStreamFocusStore.getState().exit();

    expect(panels()).toEqual({ sidebar: true, members: true });
  });
});
