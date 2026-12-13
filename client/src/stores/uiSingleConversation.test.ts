/**
 * Phones show one conversation and cannot close tabs: opening a channel or DM drops the one before,
 * while call tabs stay so the ongoing-call bar can bring them back.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useUIStore, getOpenConversations, type Tab } from "./uiStore";

const tab = (id: string, type: Tab["type"], channelId: string): Tab => ({ id, type, channelId, label: channelId });

function tabsOf(panelId = useUIStore.getState().activePanelId): string[] {
  return useUIStore.getState().panels[panelId].tabs.map((t) => `${t.type}:${t.channelId}`);
}

beforeEach(() => {
  useUIStore.setState({
    panels: { p: { id: "p", tabs: [], activeTabId: null } },
    layout: { type: "leaf", panelId: "p" },
    activePanelId: "p",
    singleConversation: true,
  });
});

describe("one conversation at a time", () => {
  it("should replace the open conversation instead of piling up tabs", () => {
    const ui = useUIStore.getState();
    ui.openTab("c1", "text", "c1");
    ui.openTab("d1", "dm", "d1");
    ui.openTab("c2", "text", "c2");

    expect(tabsOf()).toEqual(["text:c2"]);
    expect(getOpenConversations().map((c) => c.channelId)).toEqual(["c2"]);
  });

  it("should keep a voice channel and a DM call while conversations change", () => {
    const ui = useUIStore.getState();
    ui.openTab("c1", "text", "c1");
    ui.openTab("v1", "voice", "v1");
    ui.openTab("call1", "p2p", "Azra");
    ui.openTab("d1", "dm", "d1");

    expect(tabsOf()).toEqual(["voice:v1", "p2p:call1", "dm:d1"]);
    const panel = useUIStore.getState().panels.p;
    expect(panel.tabs.find((t) => t.id === panel.activeTabId)?.channelId).toBe("d1");
  });

  it("should keep only what is on screen when a phone takes over a desktop's tabs", () => {
    useUIStore.setState({
      singleConversation: false,
      panels: {
        p: { id: "p", tabs: [tab("a", "text", "c1"), tab("b", "dm", "d1"), tab("v", "voice", "v1"), tab("c", "text", "c2")], activeTabId: "b" },
      },
    });

    useUIStore.getState().setSingleConversation(true);

    expect(tabsOf()).toEqual(["dm:d1", "voice:v1"]);
  });

  it("should keep the newest conversation when the call is what is on screen", () => {
    useUIStore.setState({
      singleConversation: false,
      panels: { p: { id: "p", tabs: [tab("a", "text", "c1"), tab("b", "dm", "d1"), tab("v", "voice", "v1")], activeTabId: "v" } },
    });

    useUIStore.getState().setSingleConversation(true);

    expect(tabsOf()).toEqual(["dm:d1", "voice:v1"]);
    expect(useUIStore.getState().panels.p.activeTabId).toBe("v");
  });

  it("should drop a split side left with nothing", () => {
    useUIStore.setState({
      singleConversation: false,
      panels: {
        left: { id: "left", tabs: [tab("a", "text", "c1")], activeTabId: "a" },
        right: { id: "right", tabs: [tab("b", "dm", "d1")], activeTabId: "b" },
      },
      layout: { type: "split", direction: "horizontal", ratio: 0.5, children: [{ type: "leaf", panelId: "left" }, { type: "leaf", panelId: "right" }] },
      activePanelId: "right",
    });

    useUIStore.getState().setSingleConversation(true);

    const state = useUIStore.getState();
    expect(Object.keys(state.panels)).toEqual(["right"]);
    expect(state.layout).toEqual({ type: "leaf", panelId: "right" });
    expect(tabsOf("right")).toEqual(["dm:d1"]);
  });

  it("should bring back one conversation from a saved layout", () => {
    useUIStore.getState().restoreLayout(
      {
        panels: { s: { id: "s", tabs: [tab("a", "text", "c1"), tab("b", "dm", "d1"), tab("c", "text", "c2")], activeTabId: "b" } },
        layout: { type: "leaf", panelId: "s" },
        activePanelId: "s",
      },
      () => true
    );

    expect(getOpenConversations().map((c) => c.channelId)).toEqual(["d1"]);
  });

  it("should keep every tab on a wide screen", () => {
    useUIStore.setState({ singleConversation: false });
    const ui = useUIStore.getState();
    ui.openTab("c1", "text", "c1");
    ui.openTab("d1", "dm", "d1");

    expect(tabsOf()).toEqual(["text:c1", "dm:d1"]);
  });
});

describe("back from a phone conversation", () => {
  it("parks a call, returns to the previous chat, then leaves no visible conversation", () => {
    const ui = useUIStore.getState();
    ui.openTab("c1", "text", "c1");
    ui.openTab("v1", "voice", "v1");
    const [chat, call] = useUIStore.getState().panels.p.tabs;
    ui.backFromMobileTab(call.id);
    expect(useUIStore.getState().panels.p.activeTabId).toBe(chat.id);
    ui.backFromMobileTab(chat.id);
    expect(tabsOf()).toEqual(["voice:v1"]);
    expect(useUIStore.getState().panels.p.activeTabId).toBeNull();
    expect(getOpenConversations()).toEqual([]);
    ui.setActiveTab("p", call.id);
    ui.backFromMobileTab(call.id);
    expect(tabsOf()).toEqual(["voice:v1"]);
    expect(useUIStore.getState().panels.p.activeTabId).toBeNull();
  });

  it("ignores a delayed back from a replaced chat", () => {
    const ui = useUIStore.getState();
    ui.openTab("c1", "text", "c1");
    const [old] = useUIStore.getState().panels.p.tabs;
    ui.openTab("d1", "dm", "d1");
    ui.backFromMobileTab(old.id);
    expect(tabsOf()).toEqual(["dm:d1"]);
  });
});
