import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { ChatContext, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useMobileStore } from "../../stores/mobileStore";
import { resetUserState } from "../../stores/shared/resetUserState";
import { usePhoneReply } from "../../hooks/usePhoneReply";
import { useMessageStore } from "../../stores/messageStore";
import { useUIStore } from "../../stores/uiStore";
import { useToastStore } from "../../stores/toastStore";
import { resetOutbox, useOutboxStore } from "../../stores/outboxStore";
import type { DMMessage, User } from "../../types";
import MessageList from "./MessageList";
import MessageInput from "./MessageInput";
import DMSearchPanel from "../dm/DMSearchPanel";
import * as fileEncryption from "../../crypto/fileEncryption";
import { searchGifs, trendingGifs } from "../../api/gif";
import VoiceChatPanel from "../voice/VoiceChatPanel";
import * as voiceApi from "../../api/voiceMessages";
import * as dmApi from "../../api/dm";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { handleBack } from "../../utils/backStack";
import * as platform from "../../utils/constants";
import { initKeyboardScroll } from "../../utils/keyboardScroll";

const badgeRender = vi.hoisted(() => vi.fn(() => []));
vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: badgeRender }));
vi.mock("../../api/gif", () => ({ trendingGifs: vi.fn(), searchGifs: vi.fn() }));
vi.mock("../shared/EmojiPicker", () => ({
  default: ({ onSelect }: { onSelect: (emoji: string) => void }) =>
    <button onClick={() => onSelect("🙂")}>Choose emoji</button>,
}));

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

function chatValue(messages: ChatMessage[], over: Partial<ChatContextValue> = {}): ChatContextValue {
  return {
    mode: "dm", channelId: "d", channelName: "Mert", messages, isLoading: false, isLoadingMore: false,
    hasMore: false, fetchMessages: vi.fn(), fetchOlderMessages: vi.fn(), setScrollToMessageId: vi.fn(),
    replyingTo: null, scrollToMessageId: null, sendTyping: vi.fn(), sendMessage: vi.fn(), editMessage: vi.fn(),
    deleteMessage: vi.fn(), setReplyingTo: vi.fn(), toggleReaction: vi.fn(), isMessagePinned: () => false,
    pinMessage: vi.fn(), unpinMessage: vi.fn(), canSend: true, canManageMessages: false, showRoleColors: false,
    addFilesRef: { current: null }, members: [], sendsInBackground: true, retryPending: vi.fn(),
    discardPending: vi.fn(), ...over,
  };
}

function chat(messages: ChatMessage[], over: Partial<ChatContextValue> = {}, composer = false) {
  return <ChatContext.Provider value={chatValue(messages, over)}>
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
  useMobileStore.setState({ drafts: {} });
  useAuthStore.setState({ user: me });
  useUIStore.setState({ singleConversation: true });
  useBlockStore.setState({ blockedUserIds: [], hasLoaded: true });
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

it("isolates desktop text and files when the same panel switches channels", () => {
  useUIStore.setState({ singleConversation: false });
  const addFilesRef: ChatContextValue["addFilesRef"] = { current: null };
  const panel = (channelId: string) => chat([], { mode: "channel", channelId, addFilesRef }, true);
  const { rerender } = render(panel("first"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "private" } });
  act(() => addFilesRef.current?.([new File(["secret"], "private.txt", { type: "text/plain" })]));
  expect(screen.getByText("private.txt")).toBeTruthy();
  rerender(panel("second"));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryByText("private.txt")).toBeNull();
});

describe("phone conversation", () => {
  it("keeps focus on search across the command's next frame without rebuilding the rows", async () => {
    vi.useFakeTimers();
    const content = vi.fn(() => "held");
    const held = Object.defineProperty(message("held"), "content", { get: content });
    const open = vi.fn();
    const value = chatValue([held]);
    const page = (search: boolean) => (
      <ChatContext.Provider value={value}>
        {search && <DMSearchPanel channelId="d" onClose={vi.fn()} />}
        <MessageList />
        <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
          <MessageInput openSearch={open} />
        </ChatCommandActionsProvider>
      </ChatContext.Provider>
    );
    const { rerender } = render(page(false));
    const input = screen.getByRole("textbox");
    input.focus();
    fireEvent.change(input, { target: { value: "/search held" } });
    await act(async () => { fireEvent.click(document.querySelector(".input-send-btn")!); });
    expect(open).toHaveBeenCalledWith("held");
    content.mockClear();
    rerender(page(true));
    act(() => vi.advanceTimersToNextFrame());
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(content).not.toHaveBeenCalled();
  });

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

  it.each(["dm", "channel"] as const)("replies from the blank side of a short %s message row", (mode) => {
    const setReplyingTo = vi.fn();
    const incoming = message("short", { content: "ok" });
    render(chat([incoming], { mode, setReplyingTo }));
    const row = document.querySelector("#msg-short .msg-row")!;
    fireEvent.touchStart(row, { touches: [{ clientX: 205, clientY: 160 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: 280, clientY: 164 }] });
    expect(row.querySelector(".msg-body")).toHaveAttribute("data-reply-pull", "ready");
    fireEvent.touchEnd(row, { touches: [] });
    expect(setReplyingTo).toHaveBeenCalledWith(incoming);
  });

  it("keeps a long press on the action sheet even if the finger moves before release", () => {
    vi.useFakeTimers();
    const setReplyingTo = vi.fn();
    render(chat([message("hold"), ...Array.from({ length: 99 }, (_, i) => message(String(i)))], { setReplyingTo }));
    expect(document.querySelectorAll(".mobile-msg-emoji-bar")).toHaveLength(0);
    const target = document.querySelector("#msg-hold .msg-text")!;
    fireEvent.touchStart(target, { touches: [{ clientX: 90, clientY: 100 }] });
    act(() => vi.advanceTimersByTime(520));
    expect(document.querySelectorAll(".mobile-msg-emoji-bar")).toHaveLength(1);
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
    useMessageStore.setState({ messagesByChannel: { text: [] } });
    useMessageStore.getState().handleMessageCreate(live);
    expect(useMessageStore.getState().messagesByChannel.text.at(-1)).toBe(live);
    rerender(chat([...history, live], { mode: "channel" }));
    expect(document.querySelectorAll(".bubble-stamp")).toHaveLength(4);
    expect(screen.getByText(content)).toBeInTheDocument();
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("switches the live action immediately on typing, clearing and attaching without losing focus", async () => {
    const addFilesRef: ChatContextValue["addFilesRef"] = { current: null };
    const sendMessage = vi.fn().mockResolvedValue(true);
    render(chat([], { addFilesRef, sendMessage }, true));
    const field = screen.getByRole("textbox");
    field.focus();
    const mic = "Hold to record a voice message";
    const artwork = document.querySelector(".composer-primary .composer-swap");
    expect(artwork).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(field, { target: { value: "a" } });
    expect(screen.queryByRole("button", { name: mic })).toBeNull();
    expect(artwork).toHaveAttribute("data-alternate", "true");
    fireEvent.change(field, { target: { value: " " } });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: mic })).toBeEnabled();
    expect(artwork).toHaveAttribute("data-alternate", "false");
    const file = new File(["test"], "note.txt", { type: "text/plain" });
    act(() => addFilesRef.current?.([file]));
    const send = screen.getByRole("button", { name: "Send" });
    expect(artwork).toHaveAttribute("data-alternate", "true");
    expect(fireEvent.pointerDown(send)).toBe(false);
    await act(async () => { fireEvent.click(send); });
    expect(sendMessage).toHaveBeenCalledWith("", [file], undefined, undefined, expect.any(String));
    expect(screen.getByRole("button", { name: mic })).toBeEnabled();
    expect(artwork).toHaveAttribute("data-alternate", "false");
    expect(field).toHaveFocus();
  });

  it("moves GIFs out of attachments and keeps the same drawer through search and Back", async () => {
    vi.mocked(trendingGifs).mockResolvedValue({ success: false, error: "503" });
    render(chat([], {}, true));
    expect(screen.queryByTitle("GIF")).toBeNull();
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "hello\nworld" } });
    expect(screen.getByLabelText("Send")).toBeInTheDocument();
    const attach = screen.getByTitle("Attach file");
    fireEvent.click(attach);
    expect(attach).toHaveAttribute("aria-expanded", "true");
    const slot = document.querySelector(".phone-composer .phone-picker-slot");
    expect(slot).toHaveAttribute("data-enter");
    expect(document.querySelector(".mobile-bottom-sheet.open")).toBeNull();
    expect(screen.queryByText("GIF")).toBeNull();
    expect(document.querySelectorAll(".phone-picker-content .mobile-bs-action")).toHaveLength(3);
    const expression = screen.getByTitle("Emoji");
    const icons = expression.querySelector(".composer-swap");
    fireEvent.click(expression);
    expect(attach).toHaveAttribute("aria-expanded", "false");
    expect(icons).toHaveAttribute("data-alternate", "true");
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "Emoji", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "GIF" }));
    expect(await screen.findByText("GIF search is not available")).toBeInTheDocument();
    expect(screen.getByTitle("Show keyboard")).toBeInTheDocument();
    const drawer = document.querySelector(".phone-picker-drawer");
    expect(drawer?.parentElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Search GIFs" }));
    const search = screen.getByRole("searchbox");
    expect(search).toHaveFocus();
    expect(slot).toHaveAttribute("data-mode", "search");
    act(() => search.blur());
    expect(drawer).toContainElement(search);
    act(() => { handleBack(); });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByRole("tab", { name: "GIF", selected: true })).toBeInTheDocument();
    expect(slot).toHaveAttribute("data-mode", "open");
    act(() => { handleBack(); });
    expect(slot).not.toBeInTheDocument();
    expect(drawer).not.toBeInTheDocument();
    expect(icons).toHaveAttribute("data-alternate", "false");
    expect(expression).toHaveAccessibleName("Emoji");
    expect(field).toHaveValue("hello\nworld");
  });

  it("reveals GIFs during a horizontal swipe, ignores scrolling and swipes back to emoji", async () => {
    reduceMotion = true;
    vi.mocked(trendingGifs).mockResolvedValue({ success: true, data: { results: [], has_next: false } });
    render(chat([], { mode: "channel" }, true));
    fireEvent.click(screen.getByTitle("Emoji"));
    const track = document.querySelector<HTMLElement>(".expression-track")!;
    const start = () => fireEvent.touchStart(track, { touches: [{ clientX: 180, clientY: 120 }] });
    function move(x: number, y = 120) {
      const point = { clientX: x, clientY: y };
      fireEvent.touchMove(track, { touches: [point] });
      return () => fireEvent.touchEnd(track, { changedTouches: [point] });
    }
    start();
    move(110, 20)();
    expect(screen.getByRole("tab", { name: "Emoji" })).toHaveAttribute("aria-selected", "true");
    start();
    const finish = move(80);
    expect(track.style.transform).toBe("translate3d(-100px,0,0)");
    expect(track.querySelector(".phone-gif-picker")).toBeInTheDocument();
    finish();
    expect(await screen.findByText("No GIFs found")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "GIF", selected: true })).toBeInTheDocument();
    start();
    move(250)();
    expect(screen.getByText("Choose emoji")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Emoji", selected: true })).toBeInTheDocument();
  });

  it("sends the selected GIF as a reply even when trending arrives after the search", async () => {
    vi.useFakeTimers();
    const gif = { id: "1", title: "wave", url: "https://static.klipy.com/wave.gif",
      preview_url: "https://static.klipy.com/wave-thumb.gif", width: 32, height: 32 };
    let finishTrending: () => void;
    vi.mocked(trendingGifs).mockImplementationOnce(() => new Promise((resolve) => {
      finishTrending = () => resolve({ success: true, data: { results: [], has_next: false } });
    }));
    vi.mocked(searchGifs).mockResolvedValueOnce({ success: true, data: { results: [gif], has_next: false } });
    const sendMessage = vi.fn().mockResolvedValue(true);
    render(chat([], { replyingTo: message("parent"), sendMessage }, true));
    fireEvent.click(screen.getByTitle("Emoji"));
    fireEvent.click(screen.getByRole("tab", { name: "GIF" }));
    fireEvent.click(screen.getByRole("button", { name: "Search GIFs" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "wave" } });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(searchGifs).toHaveBeenCalledWith("wave", 24);
    await act(async () => finishTrending());
    await act(async () => { fireEvent.click(screen.getByAltText("wave")); });
    expect(sendMessage).toHaveBeenCalledWith(gif.url, [], "parent", undefined, expect.any(String));
    expect(document.querySelector(".phone-picker-drawer")).toBeNull();
  });

  it("dismisses the drawer and releases its reserved space on a downward pull", () => {
    render(chat([], {}, true));
    fireEvent.click(screen.getByTitle("Attach file"));
    const handle = document.querySelector(".phone-picker-drawer .mobile-bottom-sheet-handle")!;
    const slide = { onfinish: null as (() => void) | null, cancel: vi.fn() };
    animate.mockReturnValueOnce(slide);
    fireEvent.touchStart(handle, { touches: [{ clientX: 100, clientY: 300 }] });
    fireEvent.touchMove(handle, { touches: [{ clientX: 100, clientY: 450 }] });
    fireEvent.touchEnd(handle);
    expect(handle).toBeInTheDocument();
    act(() => slide.onfinish!());
    expect(document.querySelector(".phone-picker-drawer, .phone-picker-slot")).toBeNull();
  });

  it("keeps the emoji slot through a slow keyboard handoff and releases it if the keyboard never appears", () => {
    vi.useFakeTimers();
    render(chat([], {}, true));
    fireEvent.click(screen.getByTitle("Emoji"));
    fireEvent.click(screen.getByTitle("Show keyboard"));
    const slot = document.querySelector(".phone-picker-slot");
    act(() => {
      vi.advanceTimersByTime(190);
      window.dispatchEvent(new CustomEvent("mqvikeyboard", { detail: { phase: "willShow", duration: 350 } }));
      vi.advanceTimersByTime(200);
      window.dispatchEvent(new CustomEvent("mqvikeyboardframe", { detail: 270, cancelable: true }));
      vi.advanceTimersByTime(110);
    });
    expect(slot).toBeInTheDocument();
    act(() => { window.dispatchEvent(new CustomEvent("mqvikeyboard", { detail: { phase: "didShow" } })); });
    expect(slot).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Emoji"));
    fireEvent.click(screen.getByTitle("Show keyboard"));
    act(() => vi.advanceTimersByTime(400));
    expect(document.querySelector(".phone-picker-slot")).toBeNull();
  });

  it("slides attachments and the pinned chat down together and cancels a stale close when reopened", () => {
    render(<div className="chat-area">{chat([], {}, true)}</div>);
    const toggle = screen.getByTitle("Attach file");
    fireEvent.click(toggle);
    const drawer = document.querySelector<HTMLElement>(".phone-picker-drawer")!;
    const slot = document.querySelector<HTMLElement>(".phone-picker-slot")!;
    Object.defineProperty(slot, "offsetHeight", { value: 300 });
    const slide = { onfinish: null as (() => void) | null, cancel: vi.fn() };
    const lift = { cancel: vi.fn() };
    Object.defineProperty(drawer, "animate", { value: vi.fn().mockReturnValue(slide) });
    animate.mockReturnValue(lift);
    try {
      fireEvent.click(toggle);
      expect(drawer).toBeInTheDocument();
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(animate.mock.contexts).toContain(document.querySelector(".phone-composer"));
      expect(animate.mock.contexts).toContain(document.querySelector(".phone-bubbles"));
      const stale = slide.onfinish!;
      fireEvent.click(toggle);
      expect(slide.cancel).toHaveBeenCalledOnce();
      expect(lift.cancel).toHaveBeenCalled();
      act(() => stale());
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(slot.style.display).toBe("");
      fireEvent.click(toggle);
      act(() => slide.onfinish!());
      expect(document.querySelector(".phone-picker-slot, .phone-picker-drawer")).toBeNull();
    } finally {
      animate.mockReset();
    }
  });

  it.each(["Attach file", "Emoji"])("on Android only the %s drawer slides when dismissed", (button) => {
    vi.spyOn(platform, "getCapacitorPlatform").mockReturnValue("android");
    render(<div className="chat-area">{chat([], {}, true)}</div>);
    fireEvent.click(screen.getByTitle(button));
    const drawer = document.querySelector<HTMLElement>(".phone-picker-drawer")!;
    const slot = document.querySelector<HTMLElement>(".phone-picker-slot")!;
    expect(slot).toHaveAttribute("data-snap");
    expect(drawer).toHaveAttribute("data-enter");
    Object.defineProperty(slot, "offsetHeight", { value: 300 });
    const slide = { onfinish: null as (() => void) | null, cancel: vi.fn() };
    const play = vi.fn().mockReturnValue(slide);
    Object.defineProperty(drawer, "animate", { value: play });
    animate.mockClear();
    fireEvent.click(document.body);
    expect(play).toHaveBeenCalledOnce();
    expect(slot.style.display).toBe("none");
    expect(animate.mock.contexts).not.toContain(document.querySelector(".phone-composer"));
    expect(animate.mock.contexts).not.toContain(document.querySelector(".phone-bubbles"));
    act(() => slide.onfinish!());
    expect(document.querySelector(".phone-picker-slot, .phone-picker-drawer")).toBeNull();
  });

  it("exchanges the Android keyboard for the picker, keeps the caret and reuses the measured inset", async () => {
    vi.useFakeTimers();
    vi.spyOn(platform, "getCapacitorPlatform").mockReturnValue("android");
    const stop = await initKeyboardScroll("android");
    const root = document.documentElement;
    const signal = (phase: string, height: number) => act(() => {
      window.dispatchEvent(new CustomEvent("mqvikeyboard", {
        cancelable: phase.startsWith("will"), detail: { phase, height, inset: Math.max(0, height - 24), duration: 550 },
      }));
    });
    try {
      render(chat([], {}, true));
      const field = screen.getByRole<HTMLTextAreaElement>("textbox");
      field.focus();
      fireEvent.change(field, { target: { value: "ab" } });
      field.setSelectionRange(1, 1);
      signal("willShow", 320);
      signal("didShow", 320);
      fireEvent.click(screen.getByTitle("Emoji"));
      const slot = document.querySelector<HTMLElement>(".phone-picker-slot")!;
      expect(field).not.toHaveFocus();
      expect(slot.style.getPropertyValue("--picker-height")).toBe("296px");
      expect(slot).not.toHaveAttribute("data-enter");
      signal("willHide", 0);
      expect(root.style.getPropertyValue("--keyboard-inset")).toBe("0px");
      signal("didHide", 0);
      for (let i = 0; i < 2; i++) {
        fireEvent.click(screen.getByText("Choose emoji"));
        act(() => vi.advanceTimersToNextFrame());
      }
      expect(field).toHaveValue("a🙂🙂b");
      expect(field).not.toHaveFocus();
      fireEvent.click(screen.getByTitle("Show keyboard"));
      expect(field).toHaveFocus();
      expect(slot).toHaveAttribute("data-mode", "return");
      signal("willShow", 320);
      expect(root.style.getPropertyValue("--keyboard-inset")).toBe("296px");
      const queued = new CustomEvent("mqvikeyboardframe", { detail: 25, cancelable: true });
      expect(window.dispatchEvent(queued)).toBe(false);
      act(() => vi.advanceTimersByTime(500));
      expect(slot).toBeInTheDocument();
      signal("didShow", 320);
      expect(slot).not.toBeInTheDocument();
      signal("willHide", 0);
      signal("didHide", 0);
      fireEvent.click(screen.getByTitle("Attach file"));
      expect(document.querySelector<HTMLElement>(".phone-picker-slot")!.style.getPropertyValue("--picker-height")).toBe("296px");
      fireEvent.click(document.body);
      expect(document.querySelector(".phone-picker-slot")).toBeNull();
    } finally {
      root.style.removeProperty("--keyboard-inset");
      stop();
    }
  });

  it("counts only live incoming messages while away and keeps mention navigation available", () => {
    const held = { ...message("held"), mentions: ["me"] };
    const { rerender } = render(chat([held], { channelId: "count" }));
    const list = document.querySelector<HTMLElement>(".messages-scroll")!;
    Object.defineProperties(list, { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } });
    list.scrollTop = 800;
    fireEvent.scroll(list);
    list.scrollTop = 230;
    fireEvent.scroll(list);
    const dm = useDMStore.getState();
    dm.handleDMMessageCreate(message("incoming"));
    dm.handleDMMessageCreate(message("own", { user_id: me.id, author: me }));
    const rows = [message("history"), held, ...useDMStore.getState().messagesByChannel.d];
    rerender(chat(rows, { channelId: "count" }));
    expect(screen.getByTitle("Jump to mention")).toBeInTheDocument();
    const down = screen.getByLabelText("1 new message below");
    expect(down).toHaveTextContent("1");
    fireEvent.click(down);
    expect(list.scrollTop).toBe(1200);
    expect(down).not.toBeInTheDocument();
  });

  it("loads an older quote, highlights it and returns relative to the held row after prepend", async () => {
    const held = message("held");
    let complete: () => void;
    const fetchOlderMessages = vi.fn(() => new Promise<"loaded">((resolve) => { complete = () => resolve("loaded"); }));
    const opts = { channelId: "quote", hasMore: true, fetchOlderMessages };
    const { rerender } = render(chat([held], opts));
    const list = document.querySelector<HTMLElement>(".messages-scroll")!;
    const row = document.getElementById("msg-held")!;
    let offset = 320;
    Object.defineProperties(list, { scrollHeight: { value: 1500 }, clientHeight: { value: 300 } });
    Object.defineProperties(row, { offsetTop: { get: () => offset }, offsetHeight: { value: 80 } });
    list.scrollTop = 340;
    fireEvent.scroll(list);
    rerender(chat([held], { ...opts, scrollToMessageId: "target" }));
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
    rerender(chat([held], { ...opts, isLoadingMore: true }));
    offset += 500;
    rerender(chat([message("target"), held], opts));
    await act(async () => complete());
    expect(document.getElementById("msg-target")).toHaveClass("msg-highlight");
    expect(list.scrollTop).toBe(0);
    act(() => { handleBack(); });
    expect(list.scrollTop).toBe(840);
    expect(screen.queryByText("Return to previous position")).toBeNull();
  });

  it("distinguishes a failed quote lookup from a missing message and lets the reader return", async () => {
    const fetchOlderMessages = vi.fn().mockResolvedValue("failed");
    render(chat([message("held")], { channelId: "failed-quote", hasMore: true, fetchOlderMessages, scrollToMessageId: "older" }));
    expect(await screen.findByText("Could not load earlier messages. Try again.")).toBeInTheDocument();
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Return to previous position"));
    expect(screen.queryByText("Could not load earlier messages. Try again.")).toBeNull();
  });

  it("stops on stalled history, and never opens a blocked target automatically", async () => {
    const fetchOlderMessages = vi.fn().mockResolvedValue("loaded");
    const opts = { channelId: "missing", hasMore: true, fetchOlderMessages };
    const { rerender } = render(chat([message("held")], { ...opts, scrollToMessageId: "gone" }));
    expect(await screen.findByText("Message unavailable")).toBeInTheDocument();
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Return to previous position"));
    act(() => useBlockStore.setState({ blockedUserIds: ["blocked"] }));
    rerender(chat([message("secret", { user_id: "blocked" })], { ...opts, scrollToMessageId: "secret" }));
    expect(screen.queryByText("secret")).toBeNull();
    expect(screen.getByText("Message unavailable")).toBeInTheDocument();
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
  });

  it("does not jump when a cancelled history request completes", async () => {
    let complete: () => void;
    const fetchOlderMessages = vi.fn(() => new Promise<"loaded">((resolve) => { complete = () => resolve("loaded"); }));
    const held = message("held");
    const { rerender } = render(chat([held], { hasMore: true, fetchOlderMessages, scrollToMessageId: "target" }));
    fireEvent.click(screen.getByText("Cancel"));
    await act(async () => complete());
    rerender(chat([message("target"), held]));
    expect(document.getElementById("msg-target")).not.toHaveClass("msg-highlight");
    expect(screen.queryByText("Return to previous position")).toBeNull();
  });

  it("keeps drafts and reply targets per account, type and chat, then drops them at logout", () => {
    const view = (id: string, mode: "channel" | "dm") => <DraftChat id={id} mode={mode} />;
    const { rerender, unmount } = render(view("d", "dm"));
    const field = () => screen.getByRole("textbox");
    fireEvent.change(field(), { target: { value: "DM draft" } });
    fireEvent.click(screen.getByText("Reply A"));
    rerender(view("b", "dm"));
    expect(field()).toHaveValue("");
    expect(screen.queryByText("parent A")).toBeNull();
    fireEvent.click(screen.getByText("Reply B"));
    rerender(view("d", "channel"));
    expect(field()).toHaveValue("");
    fireEvent.change(field(), { target: { value: "channel draft" } });
    rerender(view("d", "dm"));
    expect(field()).toHaveValue("DM draft");
    expect(screen.getByText("parent A")).toBeInTheDocument();
    act(() => useAuthStore.setState({ user: other }));
    expect(field()).toHaveValue("");
    expect(screen.queryByText("parent A")).toBeNull();
    act(() => useAuthStore.setState({ user: me }));
    rerender(view("d", "channel"));
    expect(field()).toHaveValue("channel draft");
    unmount();
    resetUserState();
    expect(useMobileStore.getState().drafts).toEqual({});
  });

  it("gives a failed draft back, and leaves what is written and chosen while one goes out", async () => {
    let finish: (success: boolean) => void;
    const send = vi.fn().mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<DraftChat id="d" mode="dm" send={send} />);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "sent" } });
    fireEvent.click(screen.getByText("Reply A"));
    await act(async () => { fireEvent.click(screen.getByLabelText("Send")); });
    expect(field).toHaveValue("sent");
    expect(screen.getByText("parent A")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Send"));
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "next" } });
    fireEvent.click(screen.getByText("Reply B"));
    await act(async () => finish(true));
    expect(field).toHaveValue("next");
    expect(screen.getByText("parent B")).toBeInTheDocument();
  });

  it("uses group bubbles for voice chat on phones and keeps the browser layout", () => {
    const { rerender } = render(chat([message("voice")], { mode: "voice" }));
    expect(document.querySelector('.phone-bubbles[data-mode="voice"]')).toBeInTheDocument();
    act(() => useUIStore.setState({ singleConversation: false }));
    rerender(chat([message("desktop")]));
    expect(document.querySelector(".phone-bubbles")).toBeNull();
    expect(document.querySelector(".msg-meta")).toHaveTextContent("Mert");
  });
});

describe("paging chat history", () => {
  it("reports a resolved network failure from the DM store once and permits retry", async () => {
    const held = message("held");
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    const api = vi.spyOn(dmApi, "getDMMessages")
      .mockResolvedValueOnce({ success: false, httpStatus: 0 })
      .mockResolvedValueOnce({ success: true, data: { messages: [], has_more: false } });
    useDMStore.setState({ messagesByChannel: { d: [held] }, hasMoreByChannel: { d: true } });
    const view = render(chat([held], { hasMore: true, fetchOlderMessages: () => useDMStore.getState().fetchOlderMessages("d") }));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    await act(async () => { fireEvent.scroll(list, { target: { scrollTop: 60 } }); });
    expect(toast).toHaveBeenCalledWith("error", "Could not load earlier messages. Try again.");
    expect(list.scrollTop).toBe(60);
    await act(async () => { fireEvent.scroll(list, { target: { scrollTop: 40 } }); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledOnce();
    expect(useDMStore.getState().hasMoreByChannel.d).toBe(false);
  });

  function page(mode: ChatContextValue["mode"], electron: boolean) {
    if (electron) vi.stubGlobal("electronAPI", { platform: "darwin" });
    useUIStore.setState({ singleConversation: false });
    let finish!: () => void;
    let rejectPage!: (error: Error) => void;
    const fetchOlderMessages = vi.fn(() => new Promise<"loaded">((resolve, reject) => {
      finish = () => resolve("loaded");
      rejectPage = reject;
    }));
    const props = { channelId: "paging-" + mode, mode, hasMore: true, fetchOlderMessages };
    const held = message("held");
    const view = render(chat([held], props));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    let offset = 16;
    let height = 1300;
    Object.defineProperties(list, { scrollHeight: { get: () => height }, clientHeight: { value: 400 } });
    Object.defineProperty(document.getElementById("msg-held")!, "offsetTop", { get: () => offset });
    const scroll = (scrollTop: number) => fireEvent.scroll(list, { target: { scrollTop } });
    scroll(900);
    scroll(62);
    view.rerender(chat([held], { ...props, isLoadingMore: true }));
    return {
      list, scroll, fetchOlderMessages,
      async reject(replaced = false) {
        if (!replaced) view.rerender(chat([held], props));
        await act(async () => rejectPage(new Error("Request failed")));
      },
      replace() {
        view.rerender(chat([message("other")], { ...props, channelId: "other-chat" }));
        return view.container.querySelector<HTMLElement>(".messages-scroll")!;
      },
      async resolve() {
        await act(async () => finish());
      },
      arrive() {
        height += 93;
        view.rerender(chat([held, message("incoming")], { ...props, isLoadingMore: true }));
      },
      async complete(prepend: number) {
        offset += prepend;
        height += prepend;
        const rows = prepend ? [message("older"), held, message("incoming")] : [held];
        view.rerender(chat(rows, props));
        await act(async () => finish());
      },
    };
  }

  it.each(["dm", "channel", "voice"] as const)("keeps the %s reading offset through an overlapping arrival", async (mode) => {
    const request = page(mode, true);
    request.arrive();
    await request.complete(387);
    expect(request.list.scrollTop).toBe(62 + 387);
    expect(request.fetchOlderMessages).toHaveBeenCalledOnce();
  });

  it("respects continued scrolling while a web history page is pending", async () => {
    const request = page("channel", false);
    request.scroll(186);
    request.arrive();
    await request.complete(277);
    expect(request.list.scrollTop).toBe(186 + 277);
  });

  it("leaves the viewport untouched on an empty or failed page and permits retry", async () => {
    const request = page("dm", true);
    await request.complete(0);
    expect(request.list.scrollTop).toBe(62);
    expect(request.fetchOlderMessages).toHaveBeenCalledOnce();
    request.scroll(46);
    expect(request.fetchOlderMessages).toHaveBeenCalledTimes(2);
    await request.resolve();
  });

  it("reports a rejected request without changing the reading position", async () => {
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    const request = page("dm", true);
    await request.reject();
    expect(toast).toHaveBeenCalledWith("error", "Could not load earlier messages. Try again.");
    expect(request.list.scrollTop).toBe(62);
  });

  it("ignores a late response after another conversation takes over", async () => {
    const request = page("channel", true);
    const replacement = request.replace();
    replacement.scrollTop = 111;
    await request.resolve();
    expect(replacement.scrollTop).toBe(111);
  });

  it("keeps a late paging error out of the next conversation", async () => {
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    const request = page("channel", true);
    request.replace();
    await request.reject(true);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("Electron message bubbles", () => {
  beforeEach(() => {
    // Even the narrow-window media query above must not switch a mouse to long press.
    vi.stubGlobal("electronAPI", { platform: "darwin" });
    useUIStore.setState({ singleConversation: false });
  });

  it.each(["dm", "channel"] as const)("stages cached %s history without remounting the newest row", (mode) => {
    vi.useFakeTimers();
    const history = Array.from({ length: 68 }, (_, i) => message("held-" + i));
    const view = render(chat(history, { mode, channelId: "long" }));
    const latest = document.getElementById("msg-held-67");
    const count = () => view.container.querySelectorAll(".msg-row").length;
    const initial = count();
    expect(latest).toBeInTheDocument();
    expect(initial).toBeLessThan(history.length);
    act(() => vi.advanceTimersToNextFrame());
    expect(count()).toBeGreaterThan(initial);
    for (let i = 0; i < 4; i++) act(() => vi.advanceTimersToNextFrame());
    expect(count()).toBe(history.length);
    expect(document.getElementById("msg-held-67")).toBe(latest);
    expect(animate).not.toHaveBeenCalled();
  });

  it.each(["dm", "channel"] as const)("sizes the first %s batch for tall previews and keeps the tail mounted", (mode) => {
    vi.useFakeTimers();
    const history = Array.from({ length: 48 }, (_, i) => message("photo-" + i));
    const initial = (width?: number, height?: number) => {
      const rows = history.map((row) => ({
        ...row, content: "", attachments: [{
          id: row.id, filename: "photo.jpg", file_url: "/photo.jpg", file_size: 400,
          mime_type: "image/jpeg", thumb_width: width, thumb_height: height,
        }],
      }));
      const view = render(chat(rows, { mode, channelId: "photos" }));
      const count = () => view.container.querySelectorAll(".msg-row").length;
      const size = count();
      const tail = document.getElementById("msg-photo-47");
      expect(tail).toBeInTheDocument();
      for (let i = 0; i < 3; i++) act(() => vi.advanceTimersToNextFrame());
      expect(count()).toBe(history.length);
      expect(document.getElementById("msg-photo-47")).toBe(tail);
      view.unmount();
      return size;
    };
    const unknown = initial();
    expect(initial(1200, 40)).toBe(unknown);
    expect(initial(480, 320)).toBeLessThan(unknown);
  });

  function saveMidpoint(mode: "dm" | "channel", channelId: string, rowHeight = 50, index = 80) {
    vi.useFakeTimers();
    const history = Array.from({ length: 160 }, (_, i) => message("mid-" + i));
    const props = { mode, channelId };
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return Math.round((this.querySelector(".bubble-stack")?.childElementCount ?? 0) * rowHeight);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.parentElement ? Math.round(Array.from(this.parentElement.children).indexOf(this) * rowHeight) : 0;
    });
    const first = render(chat(history, props));
    for (let i = 0; i < 10; i++) act(() => vi.advanceTimersToNextFrame());
    const list = first.container.querySelector<HTMLElement>(".messages-scroll")!;
    fireEvent.scroll(list, { target: { scrollTop: list.scrollHeight - list.clientHeight } });
    fireEvent.scroll(list, { target: { scrollTop: Math.round(index * rowHeight) + 17 } });
    first.unmount();
    return { history, props };
  }

  it.each(["dm", "channel"] as const)("rechecks the %s top edge once after filling below the reader", (mode) => {
    const { history, props } = saveMidpoint(mode, "early-top", 50, 5);
    const fetchOlderMessages = vi.fn().mockResolvedValue("loaded");
    const view = render(chat(history, { ...props, hasMore: true, fetchOlderMessages }));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    expect(document.getElementById("msg-mid-0")).toBeInTheDocument();
    expect(document.getElementById("msg-mid-159")).toBeNull();
    fireEvent.scroll(list, { target: { scrollTop: 40 } });
    fireEvent.scroll(list, { target: { scrollTop: 0 } });
    expect(fetchOlderMessages).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i++) act(() => vi.advanceTimersToNextFrame());
    expect(document.getElementById("msg-mid-159")).toBeInTheDocument();
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
    view.rerender(chat(history, { ...props, hasMore: true, fetchOlderMessages }));
    expect(fetchOlderMessages).toHaveBeenCalledOnce();
  });

  it("drops a deferred page request if the reader moves away before staging ends", () => {
    const { history, props } = saveMidpoint("dm", "away", 50, 5);
    const fetchOlderMessages = vi.fn();
    const view = render(chat(history, { ...props, hasMore: true, fetchOlderMessages }));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    fireEvent.scroll(list, { target: { scrollTop: 0 } });
    fireEvent.scroll(list, { target: { scrollTop: 350 } });
    for (let i = 0; i < 10; i++) act(() => vi.advanceTimersToNextFrame());
    expect(fetchOlderMessages).not.toHaveBeenCalled();
  });

  it("does not page when an explicit jump ends staging at the top", () => {
    const { history, props } = saveMidpoint("channel", "jump-top", 50, 5);
    const fetchOlderMessages = vi.fn();
    const opts = { ...props, hasMore: true, fetchOlderMessages };
    const view = render(chat(history, opts));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    fireEvent.scroll(list, { target: { scrollTop: 0 } });
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      view.rerender(chat(history, { ...opts, scrollToMessageId: "mid-150" }));
      expect(document.getElementById("msg-mid-150")).toHaveClass("msg-highlight");
      view.rerender(chat(history, opts));
      expect(fetchOlderMessages).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it.each(["dm", "channel"] as const)("resumes %s around the held row before filling both sides", (mode) => {
    const { history, props } = saveMidpoint(mode, "resume");
    const view = render(chat([message("older"), ...history, message("newer")], props));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    const held = document.getElementById("msg-mid-80")!;
    expect(held).toBeInTheDocument();
    expect(document.getElementById("msg-older")).toBeNull();
    expect(document.getElementById("msg-newer")).toBeNull();
    for (let i = 0; i < 12; i++) {
      expect(held.offsetTop - list.scrollTop).toBe(-17);
      act(() => vi.advanceTimersToNextFrame());
    }
    expect(list.scrollTop).toBe(4067);
    expect(document.getElementById("msg-mid-80")).toBe(held);
    expect(list.querySelectorAll(".msg-row")).toHaveLength(162);
    expect(animate).not.toHaveBeenCalled();
  });

  it("does not accumulate rounded pixel errors as both edges expand", () => {
    const { history, props } = saveMidpoint("dm", "fractional", 50.43);
    const view = render(chat(history, props));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    const held = document.getElementById("msg-mid-80")!;
    for (let i = 0; i < 10; i++) {
      act(() => vi.advanceTimersToNextFrame());
      expect(held.offsetTop - list.scrollTop).toBe(-17);
    }
  });

  it("retains the reader through another switch during staging and a live arrival", () => {
    const { history, props } = saveMidpoint("dm", "rapid");
    const view = render(chat(history, props));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    act(() => vi.advanceTimersToNextFrame());
    const row = document.getElementById("msg-mid-76")!;
    fireEvent.scroll(list, { target: { scrollTop: row.offsetTop + 11 } });
    view.unmount();
    const next = render(chat(history, props));
    const held = document.getElementById("msg-mid-76")!;
    const current = next.container.querySelector<HTMLElement>(".messages-scroll")!;
    next.rerender(chat([...history, message("arrival")], props));
    expect(held.offsetTop - current.scrollTop).toBe(-11);
    for (let i = 0; i < 12; i++) act(() => vi.advanceTimersToNextFrame());
    expect(held.offsetTop - current.scrollTop).toBe(-11);
    expect(document.getElementById("msg-arrival")).toBeInTheDocument();
  });

  it("falls back to the saved top when the held message was removed or blocked", () => {
    const { history, props } = saveMidpoint("channel", "missing");
    const removed = render(chat(history.filter((m) => m.id !== "mid-80"), props));
    expect(removed.container.querySelector(".messages-scroll")?.scrollTop).toBe(4017);
    removed.unmount();
    useBlockStore.setState({ blockedUserIds: ["blocked"] });
    const blocked = render(chat(history.map((m) => m.id === "mid-80" ? { ...m, user_id: "blocked" } : m), props));
    expect(blocked.container.querySelector(".messages-scroll")?.scrollTop).toBe(4017);
    expect(document.getElementById("msg-mid-80")).toBeNull();
  });

  it("reveals the real tail on a local send during a mid-history restore", () => {
    const { history, props } = saveMidpoint("dm", "sending");
    const view = render(chat(history, props));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll")!;
    act(() => useOutboxStore.getState().add({
      nonce: "sent-now", kind: "dm", conversationId: props.channelId, content: "new", files: [], attachments: [],
      replyToId: null, referencedMessage: null, createdAt: time, status: "sending", failure: null,
    }));
    expect(list.querySelector(".bubble-stack")?.lastElementChild?.id).toBe("msg-pending-sent-now");
    expect(list.scrollTop).toBe(list.scrollHeight);
  });

  it("keeps a saved reading position and exposes an older search target immediately", () => {
    vi.useFakeTimers();
    const history = Array.from({ length: 64 }, (_, i) => message("saved-" + i));
    const view = render(chat(history, { channelId: "saved" }));
    for (let i = 0; i < 3; i++) act(() => vi.advanceTimersToNextFrame());
    const list = view.container.querySelector<HTMLElement>(".messages-scroll");
    if (!list) throw new Error("Missing scroll container");
    Object.defineProperty(list, "scrollHeight", { value: 1800 });
    Object.defineProperty(list, "clientHeight", { value: 400 });
    fireEvent.scroll(list, { target: { scrollTop: 1400 } });
    fireEvent.scroll(list, { target: { scrollTop: 700 } });
    view.unmount();
    const restored = render(chat(history, { channelId: "saved" }));
    expect(restored.container.querySelectorAll(".msg-row")).toHaveLength(history.length);
    expect(restored.container.querySelector(".messages-scroll")?.scrollTop).toBe(700);
    restored.rerender(chat(history, { channelId: "search" }));
    expect(document.getElementById("msg-saved-0")).toBeNull();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      restored.rerender(chat(history, { channelId: "search", scrollToMessageId: "saved-0" }));
      expect(document.getElementById("msg-saved-0")).toHaveClass("msg-highlight");
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it.each(["dm", "channel"] as const)("restores the partial %s viewport after a background arrival", (mode) => {
    vi.useFakeTimers();
    const history = Array.from({ length: 96 }, (_, i) => message("anchor-" + i));
    const props = { mode, channelId: "left-early" };
    const height = (el: HTMLElement) => (el.querySelector(".bubble-stack")?.childElementCount ?? 0) * 50;
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return height(this);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * 50 : 0;
    });
    const first = render(chat(history, props));
    const list = first.container.querySelector<HTMLElement>(".messages-scroll")!;
    expect(height(list)).toBeLessThan(history.length * 50);
    fireEvent.scroll(list, { target: { scrollTop: height(list) - 400 } });
    first.unmount();
    const reopened = render(chat([...history, message("new")], props));
    expect(reopened.container.querySelector(".messages-scroll")?.scrollTop).toBe(history.length * 50 - 400);
  });

  it("does not re-pin a scroll that precedes the browser's scroll event during history expansion", () => {
    vi.useFakeTimers();
    const history = Array.from({ length: 95 }, (_, i) => message("held-" + i));
    const view = render(chat(history, { channelId: "interrupted" }));
    const list = view.container.querySelector<HTMLElement>(".messages-scroll");
    const stack = view.container.querySelector(".bubble-stack");
    if (!list || !stack) throw new Error("Missing message history");
    Object.defineProperty(list, "scrollHeight", { value: 1800 });
    Object.defineProperty(list, "clientHeight", { value: 400 });
    fireEvent.scroll(list, { target: { scrollTop: 1400 } });
    list.scrollTop -= 260;
    act(() => resize.get(stack)?.());
    expect(list.scrollTop).toBe(1140);
    act(() => vi.advanceTimersToNextFrame());
    expect(list.scrollTop).toBe(1140);
  });

  it("shows the encrypted voice preview before downloading audio and honors a pre-play seek", async () => {
    const decrypt = vi.spyOn(fileEncryption, "decryptFile").mockResolvedValue(new File([], "voice.webm"));
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:note";
      static revokeObjectURL = vi.fn();
    });
    render(chat([message("note", {
      encryption_version: 1, content: null,
      attachments: [{ id: "clip", dm_message_id: "note", file_url: "/clip", filename: "enc",
        mime_type: "application/octet-stream", file_size: 200 }],
      e2ee_file_keys: [{ filename: "voice.webm", originalSize: 100, mimeType: "audio/webm",
        key: "k", iv: "iv", digest: "d", waveform: { durationMs: 5000, peaks: Array(40).fill(60) } }],
    })]));
    expect(document.querySelector(".electron-bubbles .voice-wave")).toBeInTheDocument();
    expect(screen.getByText("0:05")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "2.5" } });
    expect(decrypt).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
    expect(decrypt).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledOnce();
    expect(document.querySelector("audio")?.currentTime).toBe(2.5);
  });

  it.each(["dm", "channel", "voice"] as const)("keeps hover and right-click actions for %s", (mode) => {
    const reply = vi.fn();
    const incoming = message("incoming");
    const own = message("outgoing", { user_id: me.id, author: me });
    render(chat([incoming, own], { mode, setReplyingTo: reply, canManageMessages: true }, true));

    const list = document.querySelector(".chat-bubbles.electron-bubbles")!;
    expect(list.querySelectorAll(".bubble-stamp")).toHaveLength(2);
    expect(list.querySelector("#msg-incoming")).toHaveAttribute("data-side", "in");
    expect(list.querySelector("#msg-outgoing")).toHaveAttribute("data-side", "out");
    expect(list.querySelectorAll(".msg-hover-actions")).toHaveLength(2);
    expect(list.querySelector(".bubble-reply-hint")).toBeNull();
    expect(document.querySelector(".phone-composer")).toBeNull();
    expect(screen.getByTitle("GIF")).toBeInTheDocument();
    fireEvent.click(list.querySelector('#msg-incoming [title="Reply"]')!);
    expect(reply).toHaveBeenCalledWith(incoming);
    fireEvent.contextMenu(list.querySelector("#msg-outgoing .msg-body")!);
    expect(screen.getByText("Edit Message", { selector: ".ctx-item" })).toBeInTheDocument();
    expect(!!screen.queryByText("Pin Message", { selector: ".ctx-item" })).toBe(mode !== "voice");
    fireEvent.click(screen.getByText("Reply", { selector: ".ctx-item" }));
    expect(reply).toHaveBeenLastCalledWith(own);
  });

  it("animates live arrivals only and respects reduced motion", () => {
    const { rerender } = render(chat([message("history")]));
    expect(animate).not.toHaveBeenCalled();
    const dm = useDMStore.getState();
    dm.handleDMMessageCreate(message("arrived"));
    rerender(chat(useDMStore.getState().messagesByChannel.d));
    expect(animate).toHaveBeenCalledOnce();
    reduceMotion = true;
    dm.handleDMMessageCreate(message("silent"));
    rerender(chat(useDMStore.getState().messagesByChannel.d));
    expect(animate).toHaveBeenCalledOnce();
  });
});

function DraftChat({ id, mode, send }: { id: string; mode: "channel" | "dm"; send?: ChatContextValue["sendMessage"] }) {
  const target = usePhoneReply(mode, id)!;
  return <>
    <button onClick={() => target.select(message("parent A"))}>Reply A</button>
    <button onClick={() => target.select(message("parent B"))}>Reply B</button>
    {chat([], { channelId: id, mode, replyingTo: target.reply, setReplyingTo: target.select, sendMessage: send ?? vi.fn() }, true)}
  </>;
}

describe("temporary voice conversation", () => {
  const entry = { ...message("original"), session_id: "42", channel_id: "voice", attachments: [] };
  const panel = (mobile: boolean) => (
    <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <VoiceChatPanel mobile={mobile} channelId="voice" channelName="Studio" onClose={vi.fn()} />
    </ChatCommandActionsProvider>
  );

  beforeEach(() => {
    useVoiceStore.setState({ currentVoiceChannelId: "voice", _wsSend: vi.fn() });
    vi.spyOn(voiceApi, "listVoiceMessages").mockResolvedValue({
      success: true, data: { messages: [entry], before: "", can_manage_messages: true, session_id: "42" },
    });
  });
  afterEach(() => {
    cleanup();
    useVoiceStore.setState({ currentVoiceChannelId: null, _wsSend: null });
  });

  it("drops a desktop file into a reply without offering pins even to a moderator", async () => {
    useUIStore.setState({ singleConversation: false });
    const send = vi.spyOn(voiceApi, "sendVoiceMessage").mockResolvedValue({
      success: true, data: { ...entry, id: "sent", content: "sent", reply_to_id: entry.id },
    });
    render(panel(false));
    await screen.findByText("original");
    expect(screen.queryByTitle("Pin Message")).toBeNull();
    expect(screen.getByTitle("Add Reaction")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Reply"));
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    const dataTransfer = { types: ["Files"], files: [file] };
    const area = document.querySelector(".voice-room-chat .chat-area")!;
    fireEvent.dragEnter(area, { dataTransfer });
    fireEvent.drop(area, { dataTransfer });
    expect(screen.getByText(file.name)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Send"));
    await screen.findByText("sent");
    expect(send).toHaveBeenCalledWith("voice", "", [file], expect.any(Object), "original", "42");
    expect(voiceApi.listVoiceMessages).toHaveBeenCalledTimes(1);
  });

  it("retries an initial voice history failure without leaving the room", async () => {
    vi.mocked(voiceApi.listVoiceMessages).mockRejectedValueOnce(new Error("offline"));
    render(panel(true));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("original")).toBeInTheDocument();
    expect(voiceApi.listVoiceMessages).toHaveBeenCalledTimes(2);
  });

  it("clears the open search when older history belongs to a new room lifetime", async () => {
    vi.mocked(voiceApi.listVoiceMessages)
      .mockResolvedValueOnce({ success: true, data: { messages: [entry], before: "2", can_manage_messages: false, session_id: "42" } })
      .mockResolvedValueOnce({ success: true, data: { messages: [], before: "", can_manage_messages: false, session_id: "43" } })
      .mockResolvedValueOnce({ success: true, data: { messages: [], before: "", can_manage_messages: false, session_id: "43" } });
    render(panel(true));
    await screen.findByText("original");
    fireEvent.click(screen.getByRole("button", { name: "Search Messages" }));
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    await act(async () => { await useVoiceMessageStore.getState().load("voice", true); });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("original")).toBeNull();
    expect(voiceApi.listVoiceMessages).toHaveBeenCalledTimes(3);
  });

  it("sets a voice reaction from the shared picker and accepts removal", async () => {
    useUIStore.setState({ singleConversation: false });
    const react = vi.spyOn(voiceApi, "setVoiceReaction")
      .mockResolvedValueOnce({ success: true, data: [{ emoji: "🙂", count: 1, users: ["me"] }] })
      .mockResolvedValueOnce({ success: true, data: [] });
    render(panel(false));
    await screen.findByText("original");
    fireEvent.click(screen.getByTitle("Add Reaction"));
    await act(async () => { fireEvent.click(screen.getByText("Choose emoji")); });
    expect(react).toHaveBeenCalledWith("voice", entry.id, "🙂", true);
    expect(useVoiceMessageStore.getState().messagesByChannel.voice[0].reactions?.[0].count).toBe(1);
    await act(async () => { fireEvent.click(screen.getByText("Choose emoji")); });
    expect(react).toHaveBeenCalledWith("voice", entry.id, "🙂", false);
    expect(useVoiceMessageStore.getState().messagesByChannel.voice[0].reactions).toEqual([]);
  });

  it("shares the phone expression picker, swipe reply, typing and room-only draft", async () => {
    const view = render(panel(true));
    await screen.findByText("original");
    const row = document.querySelector("#msg-original .msg-row")!;
    fireEvent.touchStart(row, { touches: [{ clientX: 205, clientY: 160 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: 285, clientY: 162 }] });
    fireEvent.touchEnd(row, { touches: [] });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "unfinished" } });
    expect(useVoiceStore.getState()._wsSend).toHaveBeenCalledWith("voice_typing", { channel_id: "voice" });
    fireEvent.click(screen.getByTitle("Emoji"));
    expect(screen.getByRole("tab", { name: "GIF" })).toBeInTheDocument();
    view.unmount();
    const draft = Object.values(useMobileStore.getState().drafts)[0];
    expect(draft.text).toBe("unfinished");
    expect(draft.reply?.id).toBe("original");
    useVoiceStore.setState({ currentVoiceChannelId: "next" });
    expect(useMobileStore.getState().drafts).toEqual({});
    expect(useVoiceMessageStore.getState().messagesByChannel.voice).toBeUndefined();
  });

  it("searches older pages, skipping blocked authors and keeping the room open on Back", async () => {
    vi.mocked(voiceApi.listVoiceMessages)
      .mockResolvedValueOnce({ success: true, data: { messages: [entry], before: "2", can_manage_messages: false } })
      .mockResolvedValueOnce({ success: true, data: { messages: [{ ...entry, id: "old", content: "earlier" },
        { ...entry, id: "blocked", user_id: "blocked", content: "earlier hidden" }], before: "", can_manage_messages: false } });
    useBlockStore.setState({ blockedUserIds: ["blocked"] });
    render(panel(true));
    await screen.findByText("original");
    fireEvent.click(screen.getByRole("button", { name: "Search Messages" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "earlier" } });
    expect(await screen.findByText("earlier", { selector: "mark" })).toBeInTheDocument();
    expect(document.querySelectorAll(".dm-search-hit")).toHaveLength(1);
    expect(useVoiceMessageStore.getState().messagesByChannel.voice).toHaveLength(1);
    act(() => { handleBack(); });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByText("original")).toBeInTheDocument();
  });

  it("keeps attachments but hides unsupported interactions on a legacy server", async () => {
    vi.mocked(voiceApi.listVoiceMessages).mockResolvedValue({ success: true, data: [entry] });
    render(panel(true));
    await screen.findByText("original");
    expect(screen.getByTitle("Attach file")).toBeInTheDocument();
    expect(screen.queryByTitle("Reply")).toBeNull();
    expect(screen.queryByTitle("Add Reaction")).toBeNull();
  });
});

it("does not rerender held message bodies when a message is appended", () => {
  const first = message("one");
  const value = chatValue([first]);
  const view = render(chat([first], value));
  badgeRender.mockClear();
  view.rerender(chat([], { ...value, messages: [first, message("two")] }));
  expect(screen.getByText("two")).toBeInTheDocument();
  expect(badgeRender).toHaveBeenCalledTimes(1);
});

it("reuses held dates while the latest message is edited and reacted to", () => {
  const readDate = vi.fn(() => time);
  const held = Object.defineProperty(message("held"), "created_at", { get: readDate });
  const last = message("last");
  const value = chatValue([held, last]);
  const view = render(chat([], value));
  readDate.mockClear();
  badgeRender.mockClear();
  const edited = { ...last, content: "updated", edited_at: time };
  view.rerender(chat([], { ...value, messages: [held, edited] }));
  expect(screen.getByText("updated")).toBeInTheDocument();
  const reacted = { ...edited, reactions: [{ emoji: "👍", count: 1, users: [me.id] }] };
  view.rerender(chat([], { ...value, messages: [held, reacted] }));
  expect(document.querySelector("#msg-last .msg-reaction-btn")).toHaveAttribute("aria-pressed", "true");
  expect(badgeRender).toHaveBeenCalledTimes(2);
  expect(readDate).not.toHaveBeenCalled();
});

it("updates held neighbours and date headings as a group splits and rejoins", () => {
  const a = message("a");
  const b = message("b");
  const value = chatValue([a, b], { mode: "channel" });
  const view = render(chat([], value));
  const first = document.getElementById("msg-a");
  const second = document.getElementById("msg-b");
  expect(first).toHaveAttribute("data-joined");
  expect(second?.querySelector(".msg-name")).toBeNull();
  view.rerender(chat([], { ...value, messages: [a, message("reply", { reply_to_id: "a" }), b] }));
  expect(first).not.toHaveAttribute("data-joined");
  expect(second?.querySelector(".msg-name")).toHaveTextContent("Mert");
  view.rerender(chat([], { ...value, messages: [b] }));
  expect(second?.querySelector(".bubble-date")).toBeInTheDocument();
  view.rerender(chat([], value));
  expect(document.getElementById("msg-a")).toHaveAttribute("data-joined");
  expect(second?.querySelector(".bubble-date, .msg-name")).toBeNull();
});

it("expires desktop highlights after the jump request is consumed", () => {
  vi.useFakeTimers();
  useUIStore.setState({ singleConversation: false });
  const value = chatValue([message("target")]);
  const view = render(chat([], value));
  const row = document.getElementById("msg-target");
  if (!row) throw new Error("Missing message");
  row.scrollIntoView = vi.fn();
  view.rerender(chat([], { ...value, scrollToMessageId: "target" }));
  view.rerender(chat([], value));
  expect(row).toHaveClass("msg-highlight");
  act(() => vi.advanceTimersByTime(2000));
  expect(row).not.toHaveClass("msg-highlight");
});

it("confirms deletion inside the message sheet and cancels the first back without deleting", async () => {
  vi.useFakeTimers();
  const deleteMessage = vi.fn().mockResolvedValue(true);
  render(chat([message("mine", { user_id: me.id, author: me })], { deleteMessage }));
  const target = document.querySelector("#msg-mine .msg-text")!;
  fireEvent.touchStart(target, { touches: [{ clientX: 90, clientY: 100 }] });
  act(() => vi.advanceTimersByTime(520));
  const ask = screen.getByTitle("Delete Message");
  fireEvent.click(ask);
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  act(() => { handleBack(); });
  expect(ask).toHaveFocus();
  expect(deleteMessage).not.toHaveBeenCalled();
  fireEvent.click(ask);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); });
  expect(deleteMessage).toHaveBeenCalledExactlyOnceWith("mine");
  expect(ask).not.toBeInTheDocument();
});

it("does not burst stored reactions or changes made by other users", () => {
  const row = (users: string[]) => chat([message("hello", {
    reactions: [{ emoji: "👍", count: users.length, users }],
  })]);
  const { rerender } = render(row(["other"]));
  const button = document.querySelector(".msg-reaction-btn")!;
  expect(button).not.toHaveAttribute("data-burst");
  rerender(row(["other", "someone"]));
  expect(button).not.toHaveAttribute("data-burst");
  rerender(row(["other", "someone", "me"]));
  expect(button).toHaveAttribute("data-burst", "add");
  expect(button).toHaveAttribute("aria-pressed", "true");
  rerender(row(["other", "someone"]));
  expect(button).toHaveAttribute("data-burst", "remove");
});

it("releases only removed previews and keeps the remaining thumbnail mounted", () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = (file: File) => "blob:" + file.name;
    static revokeObjectURL = revoke;
  });
  const addFilesRef: ChatContextValue["addFilesRef"] = { current: null };
  const { unmount } = render(chat([], { addFilesRef }, true));
  act(() => addFilesRef.current?.(["a", "b"].map((id) => new File(["image"], id, { type: "image/png" }))));
  const second = screen.getByAltText("b");
  fireEvent.click(document.querySelector(".file-preview-remove")!);
  expect(screen.getByAltText("b")).toBe(second);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:a");
  unmount();
  expect(revoke).toHaveBeenLastCalledWith("blob:b");
});

it("closes the reaction picker on a second press of the button that opened it", async () => {
  useUIStore.setState({ singleConversation: false });
  render(chat([message("m", { reactions: [{ emoji: "👍", count: 1, users: ["other"] }] })]));
  for (const place of [".msg-hover-actions", ".msg-reactions"]) {
    const button = document.querySelector<HTMLElement>(`${place} .msg-reaction-add-wrap > button`)!;
    fireEvent.click(button);
    expect(await screen.findByText("Choose emoji")).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByText("Choose emoji")).toBeNull();
  }
});
