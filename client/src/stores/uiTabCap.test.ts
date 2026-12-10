/**
 * At most MAX_CONVERSATION_TABS conversation tabs stay open anywhere: past it the one looked at
 * longest ago goes, never one on screen, and call tabs are not counted.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useUIStore, getOpenConversations, MAX_CONVERSATION_TABS, type Tab } from "./uiStore";

function openChannels(count: number, from = 1) {
  for (let i = from; i < from + count; i++) useUIStore.getState().openTab(`c${i}`, "text", `c${i}`);
}

function open(): string[] {
  return getOpenConversations().map((c) => c.channelId);
}

beforeEach(() => {
  useUIStore.setState({
    panels: { p: { id: "p", tabs: [], activeTabId: null } },
    layout: { type: "leaf", panelId: "p" },
    activePanelId: "p",
    singleConversation: false,
  });
});

describe("the conversation tab cap", () => {
  it("should be ten", () => {
    expect(MAX_CONVERSATION_TABS).toBe(10);
  });

  it("should drop the oldest conversation when an eleventh opens", () => {
    openChannels(11);

    expect(open()).toHaveLength(10);
    expect(open()).not.toContain("c1");
    expect(open()).toContain("c11");
  });

  it("should keep a conversation the user went back to over one opened after it", () => {
    openChannels(10);
    const ui = useUIStore.getState();
    const c1 = ui.panels.p.tabs.find((t) => t.channelId === "c1") as Tab;
    ui.setActiveTab("p", c1.id);

    openChannels(1, 11);

    expect(open()).toContain("c1");
    expect(open()).not.toContain("c2");
  });

  it("should not count voice or call tabs, nor drop them", () => {
    useUIStore.getState().openTab("v1", "voice", "v1");
    useUIStore.getState().openTab("call1", "p2p", "Azra");
    openChannels(10);

    const tabs = useUIStore.getState().panels.p.tabs.map((t) => t.channelId);
    expect(tabs).toContain("v1");
    expect(tabs).toContain("call1");
    expect(open()).toHaveLength(10);
  });

  it("should never drop a conversation on screen in another panel", () => {
    useUIStore.setState({
      panels: {
        left: { id: "left", tabs: [{ id: "old", type: "text", channelId: "old", label: "old", lastUsed: 0 }], activeTabId: "old" },
        p: { id: "p", tabs: [], activeTabId: null },
      },
      layout: { type: "split", direction: "horizontal", ratio: 0.5, children: [{ type: "leaf", panelId: "left" }, { type: "leaf", panelId: "p" }] },
      activePanelId: "p",
    });

    openChannels(10);

    expect(open()).toContain("old");
    expect(open()).toHaveLength(10);
  });

  it("should bring back at most ten, and count tabs opened after a restart as newer", () => {
    const saved: Tab[] = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, type: "text", channelId: `r${i}`, label: `r${i}`, lastUsed: 100 + i }));
    useUIStore.getState().restoreLayout(
      { panels: { s: { id: "s", tabs: saved, activeTabId: "s11" } }, layout: { type: "leaf", panelId: "s" }, activePanelId: "s" },
      () => true
    );
    expect(open()).toHaveLength(10);
    expect(open()).not.toContain("r0");
    expect(open()).not.toContain("r1");

    openChannels(1, 50);

    expect(open()).toContain("c50");
    expect(open()).not.toContain("r2");
  });
});
