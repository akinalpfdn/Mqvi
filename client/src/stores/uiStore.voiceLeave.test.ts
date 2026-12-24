/** Closing a voice tab ends the call, and the server is told that is what ended it. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUIStore } from "./uiStore";
import { useVoiceStore } from "./voiceStore";

const leave = vi.fn();

function openedTab() {
  useUIStore.getState().openTab("vc", "voice", "General");
  for (const [panelId, panel] of Object.entries(useUIStore.getState().panels)) {
    const tab = panel.tabs.find((t) => t.channelId === "vc" && t.type === "voice");
    if (tab) return { panelId, tabId: tab.id };
  }
  throw new Error("the voice tab did not open");
}

beforeEach(() => {
  leave.mockReset();
  useVoiceStore.setState({ _onLeaveCallback: leave });
});

describe("closing a voice tab", () => {
  it("should report tab_closed when the user is in that channel's call", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "vc" });
    const { panelId, tabId } = openedTab();

    useUIStore.getState().closeTab(panelId, tabId);

    expect(leave).toHaveBeenCalledExactlyOnceWith("tab_closed");
  });

  it("should leave nothing when the call is elsewhere", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "other" });
    const { panelId, tabId } = openedTab();

    useUIStore.getState().closeTab(panelId, tabId);

    expect(leave).not.toHaveBeenCalled();
  });
});
