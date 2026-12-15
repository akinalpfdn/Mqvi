import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useDMStore } from "../../stores/dmStore";
import { useMessageStore } from "../../stores/messageStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useUIStore } from "../../stores/uiStore";
import { handleChannelEvent } from "../../hooks/ws/channelEventHandlers";
import type { Message } from "../../types";
import PanelView from "./PanelView";
import { prepareTabFlight } from "./useTabFlight";

vi.mock("../chat/MessageInput", () => ({ default: () => null }));
vi.mock("../../utils/sounds", () => ({ playNotificationSound: vi.fn() }));
vi.mock("../chat/MessageList", () => ({ default: () => null }));
vi.mock("../voice/VoiceRoom", () => ({ default: () => null }));
vi.mock("../p2p/P2PCallScreen", () => ({ default: () => null }));
vi.mock("../../cache/conversationCache", async (load) => ({
  ...await load<typeof import("../../cache/conversationCache")>(), noteConversationOpened: vi.fn(),
}));
const markDM = vi.fn();
const markChannel = vi.fn();
let finish: (() => void) | undefined;
const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate");

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState());
  useAppFocusStore.setState({ isForeground: true });
  vi.spyOn(useDMStore.getState(), "markDMReadUpTo").mockImplementation(markDM);
  vi.spyOn(useReadStateStore.getState(), "markAsRead").mockImplementation(markChannel);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false })));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 120));
  finish = undefined;
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value(this: HTMLElement) {
    const motion = { cancel: vi.fn(), onfinish: null as (() => void) | null };
    if (this.matches(".chat-area")) finish = () => motion.onfinish?.();
    return motion;
  } });
  render(<><button id="source" /><PanelView panelId={useUIStore.getState().activePanelId}
    sendTyping={vi.fn()} sendDMTyping={vi.fn()} /></>);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(Element.prototype, "animate", original);
  else Reflect.deleteProperty(Element.prototype, "animate");
});

function open(id: string, type: "dm" | "text" = "dm") {
  prepareTabFlight(document.getElementById("source")!, id);
  act(() => useUIStore.getState().openTab(id, type, id));
  expect(finish).toBeDefined();
}

it("does not acknowledge an unseen DM when the user switches away during the delay", async () => {
  open("first");
  expect(markDM).not.toHaveBeenCalled();
  open("second");
  await act(async () => finish?.());
  expect(markDM.mock.calls).toEqual([["second"]]);
});

it("waits for focus when the window backgrounds during entry", async () => {
  open("paused");
  act(() => useAppFocusStore.getState().setForeground(false));
  await act(async () => finish?.());
  expect(markDM).not.toHaveBeenCalled();
  act(() => useAppFocusStore.getState().setForeground(true));
  expect(markDM).toHaveBeenCalledWith("paused");
});

it("releases a still-visible DM when a resize interrupts its animation", async () => {
  open("resized");
  expect(markDM).not.toHaveBeenCalled();
  await act(async () => { fireEvent.resize(window); });
  expect(markDM.mock.calls).toEqual([["resized"]]);
});

it("uses the latest channel message when the entrance completes", async () => {
  useMessageStore.setState({ messagesByChannel: { c: [{ id: "old" } as Message] } });
  useReadStateStore.setState({ unreadCounts: {} });
  open("c", "text");
  await act(async () => {
    await handleChannelEvent({ op: "message_create", d: {
      id: "new", channel_id: "c", user_id: "them", author: { id: "them" }, content: "hi",
      created_at: "2026-12-12T10:00:00Z", encryption_version: 0,
    } });
  });
  expect(useReadStateStore.getState().unreadCounts.c).toBe(1);
  expect(markChannel).not.toHaveBeenCalled();
  await act(async () => finish?.());
  expect(markChannel.mock.calls).toEqual([["c", "new"]]);
});
