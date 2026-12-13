import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { ChatContext, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useMessageStore } from "../../stores/messageStore";
import { useUIStore } from "../../stores/uiStore";
import { resetOutbox, useOutboxStore } from "../../stores/outboxStore";
import type { DMMessage, User } from "../../types";
import MessageList from "./MessageList";
import MessageInput from "./MessageInput";
import * as fileEncryption from "../../crypto/fileEncryption";

vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));
vi.mock("../shared/GifPicker", () => ({ default: () => <div>Gif picker</div> }));
vi.mock("../shared/EmojiPicker", () => ({ default: () => <div>Emoji picker</div> }));

const me = { id: "me", username: "Ada" } as User;
const other = { id: "other", username: "Mert" } as User;
const time = "2026-12-12T10:00:00Z";
function message(id: string, over: Partial<DMMessage> = {}): DMMessage {
  return {
    id, user_id: other.id, author: other, content: id, created_at: time,
    dm_channel_id: "d", edited_at: null, reply_to_id: null, referenced_message: null,
    attachments: [], reactions: [], is_pinned: false, encryption_version: 0, ...over,
  };
}

function chat(messages: ChatMessage[], over: Partial<ChatContextValue> = {}, composer = false) {
  const value: ChatContextValue = {
    mode: "dm", channelId: "d", channelName: "Mert", messages, isLoading: false, isLoadingMore: false,
    hasMore: false, fetchMessages: vi.fn(), fetchOlderMessages: vi.fn(), setScrollToMessageId: vi.fn(),
    replyingTo: null, scrollToMessageId: null, sendTyping: vi.fn(), sendMessage: vi.fn(), editMessage: vi.fn(),
    deleteMessage: vi.fn(), setReplyingTo: vi.fn(), toggleReaction: vi.fn(), isMessagePinned: () => false,
    pinMessage: vi.fn(), unpinMessage: vi.fn(), canSend: true, canManageMessages: false, showRoleColors: false,
    addFilesRef: { current: null }, members: [], sendsInBackground: true, retryPending: vi.fn(),
    discardPending: vi.fn(), ...over,
  };
  return <ChatContext.Provider value={value}>
    <MessageList />
    {composer && <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <MessageInput openSearch={vi.fn()} />
    </ChatCommandActionsProvider>}
  </ChatContext.Provider>;
}

const animate = vi.fn();
let reduceMotion = false;
const resize = new Map<Element, () => void>();
beforeEach(() => {
  useAuthStore.setState({ user: me });
  useUIStore.setState({ singleConversation: true });
  useBlockStore.setState({ blockedUserIds: [] });
  useDMStore.setState({ messagesByChannel: { d: [] } });
  reduceMotion = false;
  animate.mockClear();
  Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") ? reduceMotion : true,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("ResizeObserver", class {
    callback: () => void;
    constructor(cb: () => void) { this.callback = cb; }
    observe(el: Element) { resize.set(el, this.callback); }
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetOutbox();
  resize.clear();
  Reflect.deleteProperty(Element.prototype, "animate");
  vi.unstubAllGlobals();
});

describe("phone conversation", () => {
  it("groups channel authors across short gaps, with boundaries for replies, time and day", () => {
    render(chat([
      message("a"), message("b"), message("quote", { reply_to_id: "a" }), message("after"),
      message("gap", { created_at: "2026-12-12T10:05:00Z" }),
      message("evening", { created_at: "2026-12-12T23:59:00" }),
      message("next", { created_at: "2026-12-13T00:00:00" }),
      message("mine", { user_id: me.id, author: me }),
    ], { mode: "channel" }));
    expect(document.querySelector("#msg-a .msg-name")).toHaveTextContent("Mert");
    expect(document.querySelector("#msg-a")).toHaveAttribute("data-joined");
    expect(document.querySelector("#msg-b .msg-meta")).toBeNull();
    for (const id of ["quote", "after", "gap", "next"]) {
      expect(document.querySelector("#msg-" + id + " .msg-name")).toHaveTextContent("Mert");
    }
    expect(document.querySelector("#msg-mine")).toHaveAttribute("data-side", "out");
    expect(document.querySelector("#msg-mine .msg-meta")).toBeNull();
    expect(document.querySelectorAll(".bubble-stamp")).toHaveLength(8);
  });

  it("keeps calls outside groups, blocked content hidden and locked messages readable as placeholders", () => {
    useBlockStore.setState({ blockedUserIds: ["blocked"] });
    render(chat([message("secret", { user_id: "blocked" }), message("a"),
      message("call", { message_type: "call", call_meta: {
        caller_id: "other", call_type: "voice", outcome: "missed", duration_sec: 0,
      } }),
      message("locked", { content: null, encryption_version: 1, ciphertext: "ciphertext" }),
    ]));
    expect(screen.queryByText("secret")).toBeNull();
    expect(screen.queryByText("ciphertext")).toBeNull();
    expect(screen.getByText("Encrypted message")).toBeInTheDocument();
    expect(document.querySelector("#msg-call .call-log-row")).not.toBeNull();
    expect(document.querySelector("#msg-a")).not.toHaveAttribute("data-joined");
    expect(document.querySelector("#msg-locked .first-of-group")).not.toBeNull();
  });

  it("animates a pending row once through failure, retry, confirmation and delivery", () => {
    const retryPending = vi.fn();
    const { rerender } = render(chat([], { retryPending }));
    act(() => useOutboxStore.getState().add({
      nonce: "n", kind: "dm", conversationId: "d", content: "hello", files: [], attachments: [],
      replyToId: null, referencedMessage: null, createdAt: time, status: "sending", failure: null,
    }));
    const row = document.querySelector("#msg-pending-n");
    expect(animate).toHaveBeenCalledTimes(1);
    act(() => useOutboxStore.getState().setStatus("n", "failed", "transient"));
    fireEvent.click(screen.getByText("Retry"));
    expect(retryPending).toHaveBeenCalledWith("n");
    act(() => useOutboxStore.getState().setStatus("n", "sending", null));
    const stored = message("sent", { author: me, user_id: me.id, content: "hello", client_nonce: "n" });
    act(() => {
      useDMStore.getState().handleDMMessageCreate(stored);
      rerender(chat([{ ...stored, delivered: true }]));
    });
    expect(screen.getByLabelText("Delivered")).toBeInTheDocument();
    expect(document.querySelector("#msg-sent")).toBe(row);
    expect(document.querySelectorAll(".msg")).toHaveLength(1);
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("animates simultaneous live arrivals but never history, reopens, resync or reduced motion", () => {
    const { rerender } = render(chat([]));
    const dm = useDMStore.getState();
    const rows = () => useDMStore.getState().messagesByChannel.d;
    rerender(chat([message("history")]));
    expect(animate).not.toHaveBeenCalled();
    dm.handleDMMessageCreate(message("live"));
    dm.handleDMMessageCreate(message("second"));
    rerender(chat(rows()));
    expect(animate).toHaveBeenCalledTimes(2);
    rerender(chat([message("older"), ...rows(), message("resync")]));
    rerender(chat([], { channelId: "other" }));
    rerender(chat(rows()));
    reduceMotion = true;
    dm.handleDMMessageCreate(message("reduced"));
    rerender(chat(rows()));
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it("retains the reading offset on prepend while another message arrives, and follows keyboard shrink only at the bottom", () => {
    const fetchOlderMessages = vi.fn();
    const { rerender, container } = render(chat([message("held")], { hasMore: true, fetchOlderMessages }));
    const list = container.querySelector<HTMLElement>(".messages-scroll")!;
    const held = container.querySelector<HTMLElement>("#msg-held")!;
    let height = 400;
    let offset = 0;
    Object.defineProperties(list, { scrollHeight: { get: () => 1200 }, clientHeight: { get: () => height } });
    Object.defineProperty(held, "offsetTop", { get: () => offset });
    resize.get(list)?.();
    list.scrollTop = 800;
    fireEvent.scroll(list);
    height = 200;
    resize.get(list)?.();
    expect(list.scrollTop).toBe(1200);
    list.scrollTop = 45;
    fireEvent.scroll(list);
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
    offset = 320;
    rerender(chat([message("older"), message("held"), message("new")]));
    height = 150;
    resize.get(list)?.();
    expect(list.scrollTop).toBe(365);
  });

  it("replies on release only for a deliberate right drag away from the back edge", () => {
    const setReplyingTo = vi.fn();
    const incoming = message("swipe");
    const { rerender } = render(chat([incoming], { setReplyingTo }));
    const target = document.querySelector("#msg-swipe .msg-text")!;
    const body = target.closest(".msg-body")!;
    function drag(x: number, dx: number, dy = 0) {
      fireEvent.touchStart(target, { touches: [{ clientX: x, clientY: 100 }] });
      fireEvent.touchMove(target, { touches: [{ clientX: x + dx, clientY: 100 + dy }] });
    }
    const release = () => fireEvent.touchEnd(target, { touches: [] });
    for (const [x, dx, dy] of [[12, 100, 0], [80, 70, 90], [80, 30, 0], [110, -80, 0]]) {
      drag(x, dx, dy);
      release();
    }
    drag(80, 80);
    fireEvent.touchCancel(target);
    expect(body).not.toHaveAttribute("data-reply-pull");
    drag(80, 75, 4);
    expect(body).toHaveAttribute("data-reply-pull", "ready");
    expect(setReplyingTo).not.toHaveBeenCalled();
    release();
    expect(body).not.toHaveAttribute("data-reply-pull");
    expect(setReplyingTo).toHaveBeenCalledWith(incoming);
    rerender(chat([incoming], { setReplyingTo, canSend: false }));
    drag(80, 75);
    release();
    expect(setReplyingTo).toHaveBeenCalledOnce();
  });

  it("keeps a long press on the action sheet even if the finger moves before release", () => {
    vi.useFakeTimers();
    const setReplyingTo = vi.fn();
    render(chat([message("hold")], { setReplyingTo }));
    const target = document.querySelector("#msg-hold .msg-text")!;
    fireEvent.touchStart(target, { touches: [{ clientX: 90, clientY: 100 }] });
    act(() => vi.advanceTimersByTime(520));
    expect(document.querySelector(".mobile-bottom-sheet.open")).not.toBeNull();
    fireEvent.touchMove(target, { touches: [{ clientX: 170, clientY: 100 }] });
    expect(fireEvent.touchEnd(target, { touches: [], cancelable: true })).toBe(false);
    expect(setReplyingTo).not.toHaveBeenCalled();
  });

  it("decrypts audio on demand, leaves seeking to the slider and releases the URL", async () => {
    const decrypt = vi.spyOn(fileEncryption, "decryptFile").mockResolvedValue(new File([], "audio.webm"));
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:audio";
      static revokeObjectURL = revoke;
    });
    const setReplyingTo = vi.fn();
    const { unmount } = render(chat([message("audio", {
      encryption_version: 1, content: null,
      attachments: [{ id: "a", dm_message_id: "audio", file_url: "/audio", filename: "enc",
        mime_type: "application/octet-stream", file_size: 128 }],
      e2ee_file_keys: [{ filename: "audio.webm", originalSize: 100, mimeType: "audio/webm",
        key: "k", iv: "iv", digest: "digest" }],
    })], { setReplyingTo }));
    expect(decrypt).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
    expect(decrypt).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledOnce();
    const audio = document.querySelector("audio")!;
    expect(audio).toHaveAttribute("src", "blob:audio");
    Object.defineProperty(audio, "duration", { value: 30 });
    fireEvent.durationChange(audio);
    const slider = screen.getByRole("slider");
    fireEvent.touchStart(slider, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(slider, { touches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.change(slider, { target: { value: "15" } });
    fireEvent.touchEnd(slider, { touches: [] });
    expect(audio.currentTime).toBe(15);
    expect(setReplyingTo).not.toHaveBeenCalled();
    unmount();
    expect(revoke).toHaveBeenCalledWith("blob:audio");
  });

  it("keeps one timestamp per media or text bubble and animates a real channel event", () => {
    const files = ["image/png", "audio/webm", "application/pdf"].map((mime_type, i) => ({
      id: String(i), filename: "media" + i, file_url: "blob:test", mime_type, file_size: 100,
      dm_message_id: "media",
    }));
    const history = [
      message("media", { attachments: files, content: null }),
      message("emoji", { content: "👩🏽‍💻" }),
      message("gif", { content: "https://static.klipy.com/test.gif" }),
    ];
    const { rerender } = render(chat(history, { mode: "channel" }));
    expect(screen.getByAltText("media0")).toBeInTheDocument();
    expect(document.querySelector("audio")).not.toBeNull();
    expect(screen.getByText("media2")).toBeInTheDocument();
    expect(screen.getByAltText("GIF")).toBeInTheDocument();
    expect(document.querySelector("#msg-gif .bubble-media .msg-text > .bubble-stamp")).not.toBeNull();
    expect(document.querySelector("#msg-media .bubble-media .msg-attachments > .bubble-stamp")).not.toBeNull();
    expect(document.querySelector(".bubble-audio audio")).not.toHaveAttribute("controls");
    expect(document.querySelector(".bubble-emoji")).toHaveTextContent("👩🏽‍💻");
    const content = "x".repeat(500);
    const live = {
      ...message("channel-live"), channel_id: "text", content, mentions: [], role_mentions: [], attachments: [],
    };
    useMessageStore.getState().handleMessageCreate(live);
    expect(useMessageStore.getState().messagesByChannel.text.at(-1)).toBe(live);
    rerender(chat([...history, live], { mode: "channel" }));
    expect(document.querySelectorAll(".bubble-stamp")).toHaveLength(4);
    expect(screen.getByText(content)).toBeInTheDocument();
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("keeps the phone composer compact and offers GIFs from the attachment sheet", () => {
    render(chat([], {}, true));
    expect(screen.queryByTitle("GIF")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello\nworld" } });
    expect(screen.getByLabelText("Send")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Attach file"));
    fireEvent.click(screen.getByText("GIF"));
    expect(screen.getByText("Gif picker")).toBeInTheDocument();
  });

  it("leaves the desktop and voice room layouts unchanged", () => {
    const { rerender } = render(chat([message("voice")], { mode: "voice" }));
    expect(document.querySelector(".phone-bubbles")).toBeNull();
    act(() => useUIStore.setState({ singleConversation: false }));
    rerender(chat([message("desktop")]));
    expect(document.querySelector(".phone-bubbles")).toBeNull();
    expect(document.querySelector(".msg-meta")).toHaveTextContent("Mert");
  });
});
