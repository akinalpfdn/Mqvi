import { useCallMotion } from "./useCallMotion";
/** The phone's way back to a call it navigated away from, and its mute and hang-up buttons. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";

import "../../i18n";
import OngoingCallBar from "./OngoingCallBar";
import { useP2PCall } from "../../hooks/useP2PCall";
import { useUIStore, type Tab } from "../../stores/uiStore";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useChannelStore } from "../../stores/channelStore";
import type { P2PCall, User } from "../../types";

const tab = (id: string, type: Tab["type"], channelId: string, label = channelId): Tab => ({ id, type, channelId, label });

const call: P2PCall = {
  id: "call1",
  caller_id: "me",
  caller_username: "me",
  caller_display_name: null,
  caller_avatar: null,
  receiver_id: "azra",
  receiver_username: "azra",
  receiver_display_name: "Azracim",
  receiver_avatar: null,
  call_type: "voice",
  status: "active",
  created_at: "2026-12-10T00:00:00Z",
};

function showTabs(tabs: Tab[], activeTabId: string) {
  useUIStore.setState({
    panels: { p: { id: "p", tabs, activeTabId } },
    layout: { type: "leaf", panelId: "p" },
    activePanelId: "p",
  });
}

beforeEach(() => {
  // Only the id is read here.
  useAuthStore.setState({ user: { id: "me" } as User });
  useP2PCallStore.setState({ activeCall: null, callDuration: 0, isMuted: false });
  useVoiceStore.setState({ currentVoiceChannelId: null, isMuted: false, channelTimers: {} });
});

describe("the ongoing call bar", () => {
  it("should not show without a call", () => {
    showTabs([tab("a", "text", "c1")], "a");
    render(<OngoingCallBar onToggleMute={() => {}} onDisconnect={() => {}} />);

    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("keeps the room unread count on the minimized call without marking it read on return", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "v1" });
    useVoiceMessageStore.setState({ unread: { channelId: "v1", ids: new Set(["a", "b"]) } });
    showTabs([tab("v", "voice", "v1", "Lobby"), tab("a", "text", "c1")], "a");
    render(<OngoingCallBar onToggleMute={() => {}} onDisconnect={() => {}} />);
    const button = screen.getByRole("button", { name: "Back to the call with Lobby" });
    expect(button).toHaveAttribute("aria-description", "2 unread chat messages");
    fireEvent.click(button);
    expect(useVoiceMessageStore.getState().unread?.ids.size).toBe(2);
  });

  it("should take the user back to the voice channel from another conversation", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "v1" });
    showTabs([tab("v", "voice", "v1", "Lobby"), tab("a", "text", "c1")], "a");
    render(<OngoingCallBar onToggleMute={() => {}} onDisconnect={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Back to the call with Lobby" }));

    expect(useUIStore.getState().panels.p.activeTabId).toBe("v");
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("should name and open the voice channel from the channel list when it has no tab", () => {
    useVoiceStore.setState({ currentVoiceChannelId: "v1" });
    // Only the fields the bar reads.
    useChannelStore.setState({ categoriesByServer: { s1: [{ channels: [{ id: "v1", name: "Lobby" }] }] } as never });
    showTabs([tab("a", "text", "c1")], "a");
    render(<OngoingCallBar onToggleMute={() => {}} onDisconnect={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Back to the call with Lobby" }));

    const opened = useUIStore.getState().panels.p.tabs.find((t) => t.type === "voice");
    expect(opened?.label).toBe("Lobby");
  });

  it("should leave the voice channel and mute it from the bar", () => {
    const onDisconnect = vi.fn();
    const onToggleMute = vi.fn();
    useVoiceStore.setState({ currentVoiceChannelId: "v1" });
    showTabs([tab("v", "voice", "v1", "Lobby"), tab("a", "text", "c1")], "a");
    render(<OngoingCallBar onToggleMute={onToggleMute} onDisconnect={onDisconnect} />);

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    fireEvent.click(screen.getByRole("button", { name: "End Call" }));

    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("should show a DM call with the other party's name and time, and end that call", () => {
    const endCall = vi.fn();
    const toggleMute = vi.fn(); // AppLayout's toggle, which reaches the call's mic
    const onDisconnect = vi.fn();
    useP2PCallStore.setState({ activeCall: call, callDuration: 65, endCall });
    showTabs([tab("k", "p2p", "call1", "Azracim"), tab("d", "dm", "d1")], "d");
    render(<OngoingCallBar onToggleMute={toggleMute} onDisconnect={onDisconnect} />);

    expect(screen.getByRole("button", { name: "Back to the call with Azracim" })).toHaveTextContent("Azracim");
    expect(screen.getByText("1:05")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    fireEvent.click(screen.getByRole("button", { name: "End Call" }));

    expect(toggleMute).toHaveBeenCalledTimes(1);
    expect(endCall).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  // The bar showed while the call still rang on the receiver's phone, behind the incoming-call screen.
  it("should wait for the receiver to answer before showing a DM call", () => {
    useP2PCallStore.setState({ activeCall: { ...call, caller_id: "azra", receiver_id: "me", status: "ringing" } });
    showTabs([tab("d", "dm", "d1")], "d");
    render(<OngoingCallBar onToggleMute={vi.fn()} onDisconnect={vi.fn()} />);

    expect(screen.queryByRole("button", { name: /Back to the call/ })).toBeNull();
  });

  it("should stay out of the way on the call's own screen", () => {
    useP2PCallStore.setState({ activeCall: call });
    showTabs([tab("k", "p2p", "call1", "Azracim"), tab("d", "dm", "d1")], "k");
    render(<OngoingCallBar onToggleMute={() => {}} onDisconnect={() => {}} />);

    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });
});

describe("mobile call continuity", () => {
  it("does not toggle the channel microphone for an outgoing ring", () => {
    const toggle = vi.fn();
    showTabs([], "");
    useP2PCallStore.setState({ activeCall: { ...call, status: "ringing" } });
    render(<OngoingCallBar onToggleMute={toggle} onDisconnect={vi.fn()} />);
    expect(screen.getByText("Calling…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(toggle).not.toHaveBeenCalled();
  });

  it("follows reconnect and server moderation, then disappears on handover", () => {
    showTabs([tab("v", "voice", "v1", "Studio")], "");
    useVoiceStore.setState({ currentVoiceChannelId: "v1", voiceJoinId: "join", voiceJoinAcked: false });
    render(<OngoingCallBar onToggleMute={vi.fn()} onDisconnect={vi.fn()} />);
    expect(screen.getByText("Connecting...")).toBeInTheDocument();
    act(() => useVoiceStore.setState({ voiceJoinAcked: true, voiceReconnectingSince: 100 }));
    expect(screen.getByText("Reconnecting…")).toBeInTheDocument();
    act(() => useVoiceStore.setState({ voiceReconnectingSince: null, isServerMuted: true }));
    expect(screen.getByRole("button", { name: "Server Muted" })).toBeDisabled();
    act(() => useVoiceStore.setState({ currentVoiceChannelId: null, wasReplaced: true }));
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("ignores a stale press when a new call replaces the old one", () => {
    const hangUp = vi.fn();
    showTabs([], "");
    useP2PCallStore.setState({ activeCall: call, endCall: hangUp, mediaStatus: "connecting" });
    render(<OngoingCallBar onToggleMute={vi.fn()} onDisconnect={vi.fn()} />);
    const button = screen.getByRole("button", { name: "End Call" });
    act(() => {
      useP2PCallStore.setState({ activeCall: { ...call, id: "replacement" }, mediaStatus: "reconnecting" });
      fireEvent.click(button);
    });
    expect(hangUp).not.toHaveBeenCalled();
    expect(screen.getByText("Reconnecting…")).toBeInTheDocument();
    act(() => useP2PCallStore.setState({ activeCall: { ...call, id: "replacement", status: "ended" } }));
    expect(screen.queryByRole("region")).toBeNull();
  });
});

it("minimizes and restores only the current call, returning to the same chat after a peer hang-up", () => {
  const start = vi.fn();
  const endCall = vi.fn();
  useUIStore.setState({ ...useUIStore.getInitialState(), singleConversation: true });
  useUIStore.getState().openTab("d", "dm", "Friend");
  useP2PCallStore.setState({ activeCall: null, mediaStatus: null, joinCallRoom: start, endCall });
  const panel = () => {
    const ui = useUIStore.getState();
    return ui.panels[ui.activePanelId];
  };
  const current = () => panel().tabs.find((tab) => tab.id === panel().activeTabId);
  const hook = renderHook(() => useP2PCall());
  render(<OngoingCallBar onToggleMute={vi.fn()} onDisconnect={vi.fn()} />);
  act(() => useP2PCallStore.setState({ activeCall: { ...call, status: "ringing" } }));
  expect(current()?.channelId).toBe("call1");
  act(() => useUIStore.getState().backFromMobileTab(panel().activeTabId!));
  expect(current()?.channelId).toBe("d");
  act(() => useP2PCallStore.setState({ activeCall: call }));
  expect(start).toHaveBeenCalledOnce();
  expect(current()?.channelId).toBe("d");
  hook.unmount();
  renderHook(() => useP2PCall());
  expect(current()?.channelId).toBe("d");
  fireEvent.click(screen.getByRole("button", { name: "Back to the call with Azracim" }));
  expect(current()?.channelId).toBe("call1");
  act(() => useP2PCallStore.setState({ activeCall: { ...call, id: "call2" } }));
  expect(panel().tabs.filter((tab) => tab.type === "p2p").map((tab) => tab.channelId)).toEqual(["call2"]);
  act(() => useP2PCallStore.setState({ activeCall: null }));
  expect(current()?.channelId).toBe("d");
  expect(screen.queryByRole("region")).toBeNull();
  expect(endCall).not.toHaveBeenCalled();
});

it.each([false, true])("only completes a minimize for its own session (replaced=%s)", (replaced) => {
  const current = tab("p2p", "p2p", call.id);
  useUIStore.setState({ singleConversation: true });
  showTabs([current], current.id);
  useP2PCallStore.setState({ activeCall: call });
  const slide = { cancel: vi.fn(), onfinish: null as (() => void) | null };
  const animate = vi.fn(() => slide);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const view = renderHook(() => useCallMotion(current));
  const stack = document.createElement("div");
  const page = document.createElement("div");
  page.className = "phone-page";
  stack.append(page);
  document.body.append(stack);
  Object.defineProperty(page, "animate", { value: animate });
  view.result.current.stack.current = stack;
  try {
    view.result.current.minimize?.();
    view.result.current.minimize?.();
    expect(animate).toHaveBeenCalledOnce();
    expect(useUIStore.getState().panels.p.activeTabId).toBe("p2p");
    if (replaced) useP2PCallStore.setState({ activeCall: { ...call, id: "replacement" } });
    act(() => slide.onfinish?.());
    expect(useUIStore.getState().panels.p.activeTabId === "p2p").toBe(replaced);
    expect(useP2PCallStore.getState().activeCall?.id).toBe(replaced ? "replacement" : call.id);
  } finally {
    view.unmount();
    stack.remove();
    vi.unstubAllGlobals();
  }
  expect(slide.cancel).toHaveBeenCalledOnce();
});
