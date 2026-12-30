/** Stickers as the user meets them: picking, sending, reading, saving and making them. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { ChatContext, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useConfirmStore } from "../../stores/confirmStore";
import { handleSystemEvent } from "../../hooks/ws/systemEventHandlers";
import { resetOutbox, useOutboxStore } from "../../stores/outboxStore";
import { resetUserState } from "../../stores/shared/resetUserState";
import { previewOf } from "../../stores/shared/dmPreview";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import { handleBack } from "../../utils/backStack";
import type { DMMessage, MessageSticker, Sticker, StickerLibrary, User } from "../../types";
import MessageInput from "../chat/MessageInput";
import MessageList from "../chat/MessageList";
import ConfirmDialog from "../shared/ConfirmDialog";
import StickersModal from "./StickersModal";
import { EDIT_SAVED, SAVED } from "./stickerPlaces";

const api = vi.hoisted(() => ({
  getStickers: vi.fn(), createStickerPack: vi.fn(), renameStickerPack: vi.fn(), deleteStickerPack: vi.fn(),
  orderStickerPacks: vi.fn(), orderStickers: vi.fn(), uploadSticker: vi.fn(), saveSticker: vi.fn(),
  addToStickerPack: vi.fn(), takeFromStickerPack: vi.fn(), removeStickers: vi.fn(),
}));
vi.mock("../../api/stickers", () => api);
const pictures = vi.hoisted(() => ({ readPicture: vi.fn(), encodeSticker: vi.fn() }));
vi.mock("../../utils/stickerImage", () => pictures);
// Turns are for StickerPicture.test.tsx: here every picture has its own at once.
vi.mock("../../utils/pacer", () => ({ createPacer: () => ({ ask: (start: () => void) => { start(); return () => {}; } }) }));
vi.mock("../shared/EmojiPicker", () => ({ default: () => null }));
vi.mock("../../api/gif", () => ({ trendingGifs: async () => ({ success: true, data: { results: [] } }), searchGifs: vi.fn() }));
vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

const me = { id: "me", username: "Ada" } as User;
const bob = { id: "bob", username: "Mert" } as User;
const sticker = (id: string, over: Partial<Sticker> = {}): Sticker => ({ id, file_url: `/f/${id}`, width: 100, height: 50, animated: false, ...over });
const library = (): StickerLibrary => ({
  revision: 1,
  stickers: ["c", "b", "a"].map((id) => sticker(id)),
  packs: [{ id: "p1", name: "Cats", sticker_ids: ["a", "b"] }, { id: "p2", name: "Dogs", sticker_ids: [] }],
  recent: ["b"],
  limits: { max_edge: 512, min_edge: 16, max_bytes: 1, max_animated_bytes: 1, max_duration_ms: 1, max_packs: 20, max_per_user: 500 },
});
const ok = <T,>(data?: T) => ({ success: true, httpStatus: 200, data });
/** Everything the server has. */
const everything = (held = library()) => ok({ ...held, full: true, gone: [], pack_order: held.packs.map((p) => p.id) });
/** A change it took: the next one after what the store has. */
const took = (over = {}) => {
  const from = useStickerStore.getState().library?.revision ?? 0;
  return ok({ from, to: from + 1, ...over });
};

const sendSticker = vi.fn<NonNullable<ChatContextValue["sendSticker"]>>();
const sendMessage = vi.fn<ChatContextValue["sendMessage"]>();
const setReplyingTo = vi.fn();

function message(id: string, over: Partial<ChatMessage> = {}): ChatMessage {
  return { id, user_id: bob.id, author: bob, content: "Sticker", created_at: "2026-12-28T10:00:00Z", edited_at: null, reply_to_id: null,
    referenced_message: null, attachments: [], reactions: [], encryption_version: 0, ...over };
}
function chat(over: Partial<ChatContextValue> = {}) {
  const value: ChatContextValue = {
    mode: "dm", channelId: "d", channelName: "Mert", messages: [], isLoading: false, isLoadingMore: false, hasMore: false,
    fetchMessages: vi.fn(), fetchOlderMessages: vi.fn(), setScrollToMessageId: vi.fn(), replyingTo: null, scrollToMessageId: null,
    sendTyping: vi.fn(), sendMessage, sendSticker, sendsInBackground: true, retryPending: vi.fn(), discardPending: vi.fn(),
    editMessage: vi.fn(), deleteMessage: vi.fn(), setReplyingTo, toggleReaction: vi.fn(), canSend: true, canManageMessages: false,
    showRoleColors: false, addFilesRef: { current: null }, members: [], ...over,
  };
  return <ChatContext.Provider value={value}>
    <MessageList />
    <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <MessageInput openSearch={vi.fn()} />
    </ChatCommandActionsProvider>
    <ConfirmDialog />
  </ChatContext.Provider>;
}
const openPicker = () => fireEvent.click(screen.getByRole("button", { name: "Stickers" }));
const shown = () => Array.from(document.querySelectorAll(".sticker-grid img"), (img) => img.getAttribute("src"));
const toasts = () => useToastStore.getState().toasts.map((item) => item.message);

let calm = false;
beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  calm = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: calm && query.includes("reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  sendSticker.mockResolvedValue(true);
  api.getStickers.mockImplementation(async () => everything());
  useAuthStore.setState({ user: me });
  useBlockStore.setState({ blockedUserIds: [], hasLoaded: true });
  useUIStore.setState({ singleConversation: false });
  useToastStore.setState({ toasts: [] });
  useStickerStore.setState({ available: true, library: library() });
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  resetOutbox();
  act(() => resetUserState());
  vi.unstubAllGlobals();
});

describe("the picker", () => {
  it("should open on the recent ones, then show everything saved and each pack under its tab", () => {
    render(chat());
    openPicker();
    expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Recently used", "Saved", "Cats", "Dogs"]);
    expect(shown()).toEqual(["/f/b"]);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Recently used" }), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Saved", selected: true }));
    expect(shown()).toEqual(["/f/c", "/f/b", "/f/a"]);
    fireEvent.click(screen.getByRole("tab", { name: "Cats" }));
    expect(shown()).toEqual(["/f/a", "/f/b"]);
  });

  it("should send once, close, answer the reply and leave the written text", async () => {
    let answer!: (sent: boolean) => void;
    sendSticker.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(chat({ replyingTo: message("parent") }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a sentence" } });
    openPicker();
    const cell = screen.getByRole("button", { name: "Sticker 1" });
    fireEvent.click(cell);
    fireEvent.click(cell);
    await act(async () => {});
    expect(sendSticker.mock.calls).toEqual([[sticker("b"), "parent", expect.any(String)]]);
    expect(screen.queryByRole("tablist")).toBeNull();
    await act(async () => answer(true));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("half a sentence");
    expect(setReplyingTo).toHaveBeenCalledWith(null);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("should close on a second press of its button", async () => {
    vi.useFakeTimers();
    try {
      render(chat());
      openPicker();
      act(() => { vi.runOnlyPendingTimers(); });
      const button = screen.getByRole("button", { name: "Stickers" });
      fireEvent.mouseDown(button);
      fireEvent.click(button);
      expect(screen.queryByRole("tablist")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("should send a sticker picked during a group's upload once that is done, and each of two quick ones", async () => {
    const answers: ((sent: boolean) => void)[] = [];
    const pending = () => new Promise<boolean>((resolve) => { answers.push(resolve); });
    sendMessage.mockImplementation(pending);
    sendSticker.mockImplementation(pending);
    render(chat({ mode: "group", sendsInBackground: false }));
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "hi" } });
    fireEvent.keyDown(field, { key: "Enter" });
    for (const name of ["Recently used", "Cats"]) {
      openPicker();
      fireEvent.click(screen.getByRole("tab", { name }));
      fireEvent.click(screen.getByRole("button", { name: "Sticker 1" }));
    }
    await act(async () => {});
    expect(sendSticker).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await act(async () => answers[i](true));
    expect(sendSticker.mock.calls.map(([sent]) => sent.id)).toEqual(["b", "a"]);
  });

  it("should not be offered by an older server or where the conversation takes no stickers", () => {
    const { rerender } = render(chat({ sendSticker: undefined }));
    expect(screen.queryByRole("button", { name: "Stickers" })).toBeNull();
    act(() => useStickerStore.setState({ available: false }));
    rerender(chat());
    expect(screen.queryByRole("button", { name: "Stickers" })).toBeNull();
  });

  it("should offer another try when nothing could be loaded", async () => {
    useStickerStore.setState({ library: null });
    api.getStickers.mockResolvedValueOnce({ success: false, httpStatus: 503 });
    render(chat());
    openPicker();
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    expect(await screen.findByRole("tab", { name: "Cats" })).toBeTruthy();
  });

  it("should lead a new user to adding pictures, without asking for a pack", async () => {
    const none = { ...library(), stickers: [], packs: [], recent: [] };
    useStickerStore.setState({ library: none });
    api.getStickers.mockResolvedValue(everything(none));
    pictures.readPicture.mockImplementation(async (file: File) => ({ moving: file }));
    api.uploadSticker.mockImplementation(async () => took({ sticker: sticker("n") }));
    render(chat());
    openPicker();
    expect(screen.getByRole("tab", { name: "Saved", selected: true })).toBeTruthy();
    fireEvent.click(within(document.querySelector<HTMLElement>(".sticker-empty")!).getByRole("button", { name: "Add stickers" }));
    const file = new File(["n"], "n");
    await act(async () => { fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files: [file] } }); });
    expect(api.uploadSticker).toHaveBeenCalledWith(file, null);
    expect(shown()).toEqual(["/f/n"]);
  });

  it("should make only the first cells of a long list, and more at the end of them", () => {
    const seen: ((isIntersecting: boolean) => void)[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.callback = callback; }
      observe(el: Element) { if (el.matches(".sticker-grid-end")) seen.push((isIntersecting) => this.callback([{ isIntersecting }])); }
      disconnect() {}
    });
    useStickerStore.setState({ library: { ...library(), recent: [], stickers: Array.from({ length: 1150 }, (_, i) => sticker(`s${i}`)) } });
    render(chat());
    openPicker();
    const cells = () => document.querySelectorAll(".sticker-grid .sticker-cell").length;
    expect(cells()).toBe(90);
    act(() => seen[0](true));
    expect(cells()).toBe(180);
  });

  it("should go with the account that signs out while it is open", () => {
    render(chat());
    openPicker();
    act(() => resetUserState());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(shown()).toEqual([]);
  });

  it("should load only what is near the view, and stop a moving one that leaves it", () => {
    const watched = new Map<Element, (isIntersecting: boolean) => void>();
    vi.stubGlobal("IntersectionObserver", class {
      callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.callback = callback; }
      observe(el: Element) { watched.set(el, (isIntersecting) => this.callback([{ isIntersecting }])); }
      disconnect() {}
    });
    useStickerStore.setState({ library: { ...library(), recent: [],
      stickers: [sticker("a", { animated: true }), sticker("b")], packs: [] } });
    render(chat());
    openPicker();
    expect(shown()).toEqual([]);
    const boxes = Array.from(document.querySelectorAll(".sticker-grid .sticker-picture"));
    const scroll = (near: boolean) => act(() => boxes.forEach((box) => watched.get(box)?.(near)));
    scroll(true);
    expect(shown()).toEqual(["/f/a", "/f/b"]);
    scroll(false);
    expect(shown()).toEqual(["/f/b"]);
  });

  it("should keep a moving one still for who asked for less motion", () => {
    calm = true;
    useStickerStore.setState({ library: { ...library(), recent: [],
      stickers: [sticker("a", { animated: true }), sticker("b")], packs: [] } });
    render(chat());
    openPicker();
    expect(shown()).toEqual(["/f/b"]);
    expect(document.querySelectorAll(".sticker-grid canvas")).toHaveLength(1);
  });
});

describe("a sticker in the chat", () => {
  const received = (over: Partial<MessageSticker> = {}) => message("m1", { sticker: { ...sticker("x"), ...over } });
  const menu = () => {
    fireEvent.contextMenu(document.querySelector("#msg-m1 .msg")!);
    return Array.from(document.querySelectorAll(".ctx-item"), (item) => item.textContent);
  };

  it("should show the picture and never its stand-in text", () => {
    render(chat({ messages: [received()] }));
    expect(document.querySelector(".msg-sticker img")?.getAttribute("src")).toBe("/f/x");
    expect(document.querySelector("#msg-m1 .msg-text")?.textContent).not.toContain("Sticker");
  });

  it("should offer neither copy nor edit, even on the user's own", () => {
    render(chat({ messages: [{ ...received(), user_id: me.id, author: me }] }));
    const items = menu();
    expect(items).toContain("Save to my stickers");
    expect(items).not.toContain(i18n.t("chat:copyMessage"));
    expect(items).not.toContain(i18n.t("chat:editMessage"));
  });

  it("should leave a mark in place of one an admin removed or whose file cannot be loaded", async () => {
    const { rerender } = render(chat({ messages: [received({ file_url: "", removed: true })] }));
    expect(screen.getByRole("img", { name: "This sticker was removed" })).toBeTruthy();
    expect(menu()).not.toContain("Save to my stickers");
    rerender(chat({ messages: [received()] }));
    vi.useFakeTimers();
    for (let i = 0; i < 3; i++) {
      fireEvent.error(document.querySelector(".msg-sticker img")!);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    }
    vi.useRealTimers();
    expect(document.querySelector(".msg-sticker .sticker-missing")).toBeTruthy();
    rerender(chat({ messages: [received({ file_url: "/f/x?newer" })] }));
    expect(document.querySelector(".msg-sticker img")?.getAttribute("src")).toBe("/f/x?newer");
  });

  it.each(["channel", "dm", "group"] as const)("should be saved from a %s message with one press, by naming that message", async (mode) => {
    api.saveSticker.mockImplementation(async () => took({ sticker: sticker("x") }));
    render(chat({ mode, messages: [received()] }));
    fireEvent.click(document.querySelector("button.msg-sticker")!);
    const card = within(document.querySelector<HTMLElement>(".sticker-card")!);
    await act(async () => { fireEvent.click(card.getByRole("button", { name: "Save to my stickers" })); });
    expect(api.saveSticker).toHaveBeenCalledWith({ kind: mode, message_id: "m1" });
    expect(card.getByRole("status").textContent).toBe("Saved to your stickers");
    expect(useStickerStore.getState().library?.stickers[0].id).toBe("x");
  });

  it("should go from the open chat, its card and the picker the moment an admin takes it down", async () => {
    useStickerStore.setState({ library: { ...library(), recent: ["b", "c"] } });
    render(chat({ messages: [message("m1", { sticker: sticker("b") }), message("m2", { sticker: sticker("c") })] }));
    openPicker();
    fireEvent.click(document.querySelector("#msg-m1 button.msg-sticker")!);
    expect(document.querySelector(".sticker-card")).toBeTruthy();
    await act(async () => { await handleSystemEvent({ op: "sticker_removed", d: { sticker_id: "b" } }, {} as never, vi.fn()); });
    expect(within(document.querySelector<HTMLElement>("#msg-m1")!).getByRole("img", { name: "This sticker was removed" })).toBeTruthy();
    expect(document.querySelector("#msg-m1 button.msg-sticker")).toBeNull();
    expect(document.querySelector(".sticker-card")).toBeNull();
    expect(Array.from(document.querySelectorAll("img"), (img) => img.getAttribute("src")).filter((src) => src === "/f/b")).toEqual([]);
    expect(document.querySelector("#msg-m2 img")).toBeTruthy();
  });

  it("should be saved from the message's menu at once, and say so", async () => {
    api.saveSticker.mockImplementationOnce(async () => took({ sticker: sticker("x") })).mockResolvedValueOnce({ success: false, httpStatus: 413 });
    render(chat({ messages: [received()] }));
    for (const said of ["Saved to your stickers", "Your storage is full."]) {
      menu();
      await act(async () => { fireEvent.click(screen.getByText("Save to my stickers")); });
      expect(toasts().at(-1)).toBe(said);
    }
    expect(document.querySelector(".sticker-card")).toBeNull();
  });

  it("should say when it is already saved", () => {
    render(chat({ messages: [message("m1", { sticker: sticker("c") })] }));
    fireEvent.click(document.querySelector("button.msg-sticker")!);
    const card = within(document.querySelector<HTMLElement>(".sticker-card")!);
    expect(card.getByRole("status").textContent).toBe("Saved to your stickers");
    expect(card.queryByRole("button", { name: "Save to my stickers" })).toBeNull();
  });

  it("should show a waiting one as the picture, without the actions a stored message has", () => {
    useOutboxStore.getState().add({ nonce: "n1", kind: "dm", conversationId: "d", content: "", sticker: sticker("a"), files: [], attachments: [],
      replyToId: null, referencedMessage: null, createdAt: "2026-12-28T10:00:00Z", status: "failed", failure: "transient" });
    render(chat());
    expect(document.querySelector("span.msg-sticker img")?.getAttribute("src")).toBe("/f/a");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("should be named in the reader's language where only text fits", async () => {
    i18n.addResource("tr", "chat", "sticker", "Çıkartma");
    await i18n.changeLanguage("tr");
    const target = { ...received(), id: "m0" };
    render(chat({ replyingTo: target, messages: [message("m1", { content: "nice", reply_to_id: "m0",
      referenced_message: { id: "m0", author: bob, content: "Sticker", sticker: true } })] }));
    expect(document.querySelector(".reply-bar-text")?.textContent).toBe("Çıkartma");
    expect(document.querySelector(".msg-reply-content")?.textContent).toBe("Çıkartma");
    expect(previewOf({ ...target, dm_channel_id: "d" } as DMMessage)).toMatchObject({ kind: "text", sticker: true });
  });
});

describe("the editor", () => {
  const picture = (name: string) => new File([name], name, { type: "image/png" });
  /** From the pack that is open, through its plus. */
  const choose = async (...files: File[]) => {
    const plus = screen.queryByRole("button", { name: "Add stickers" });
    if (plus) fireEvent.click(plus);
    await act(async () => { fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files } }); });
  };
  const onClose = vi.fn();
  const open = (place = "p1") => render(<><StickersModal place={place} onClose={onClose} /><ConfirmDialog /></>);
  const held = () => useStickerStore.getState().library;
  const title = () => document.querySelector(".modal-title")?.textContent;

  beforeEach(() => {
    api.uploadSticker.mockImplementation(async (blob: File) => took({ sticker: sticker(blob.name ?? "framed") }));
    pictures.encodeSticker.mockResolvedValue(new Blob(["small"]));
  });

  const still = (file: File, over = {}) => ({ still: file, width: 400, height: 200, fits: false, ...over });

  it("should add a moving picture as it is, and ask how to cut a single still one", async () => {
    open();
    const moving = picture("moving");
    pictures.readPicture.mockResolvedValueOnce({ moving });
    await choose(moving);
    expect(api.uploadSticker).toHaveBeenCalledWith(moving, "p1");
    const large = still(picture("large"));
    pictures.readPicture.mockResolvedValueOnce(large);
    await choose(picture("large"));
    expect(api.uploadSticker).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "As it is", pressed: true })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add" })); });
    expect(pictures.encodeSticker).toHaveBeenCalledWith(large, library().limits, { shape: "whole" });
    expect(shown()).toEqual(["/f/a", "/f/b", "/f/moving", "/f/framed"]);
    expect(screen.queryByRole("dialog", { name: "Cut the picture" })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:x");
  });

  it("should take several at once without asking, and tell once why some were left out", async () => {
    open();
    pictures.readPicture.mockImplementation(async (file: File) => file.name.startsWith("bad") ? { refused: "stickerInvalidImage" } : still(file));
    await choose(picture("bad1"), picture("one"), picture("bad2"));
    expect(screen.queryByRole("dialog", { name: "Cut the picture" })).toBeNull();
    expect(api.uploadSticker).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(["2 pictures were not added. This file can't be a sticker. Use a picture."]);
  });

  it("should say of a picture far wider than high that its size is wrong, not that it is too large", async () => {
    open();
    pictures.readPicture.mockImplementation(async (file: File) => still(file, { width: 8000, height: 100 }));
    await choose(picture("one"), picture("two"));
    expect(api.uploadSticker).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["2 pictures were not added. This picture's width or height doesn't suit a sticker."]);
  });

  it("should stop asking once no more can be kept", async () => {
    open();
    pictures.readPicture.mockImplementation(async (file: File) => ({ moving: file }));
    api.uploadSticker.mockResolvedValue({ success: false, httpStatus: 400, code: "sticker_limit" });
    await choose(...Array.from({ length: 30 }, (_, i) => picture(String(i))));
    expect(api.uploadSticker.mock.calls.length).toBeLessThan(5);
    expect(toasts()).toEqual(["30 pictures were not added. You have reached the most stickers you can keep."]);
  });

  it("should take dropped and pasted pictures without the chat behind it seeing them", async () => {
    const behind = vi.fn();
    render(<div onDrop={behind}><StickersModal place="p1" onClose={onClose} /></div>);
    pictures.readPicture.mockImplementation(async (file: File) => ({ moving: file }));
    const drop = (at: string) => act(async () => {
      fireEvent.drop(document.querySelector(at)!, { dataTransfer: { files: [picture("dropped")], types: ["Files"] } });
    });
    await drop(".modal-title");
    await act(async () => { fireEvent.paste(document.body, { clipboardData: { files: [picture("pasted")] } }); });
    expect(shown()).toEqual(["/f/a", "/f/b", "/f/dropped", "/f/pasted"]);
    pictures.readPicture.mockResolvedValue(still(picture("large")));
    await choose(picture("large"));
    await drop(".sticker-cutter");
    expect(pictures.readPicture).toHaveBeenCalledTimes(3);
    expect(behind).not.toHaveBeenCalled();
  });

  const pick = async (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Sticker 1" }));
    await act(async () => { fireEvent.click(screen.getByText(label)); });
  };

  it("should show a pack alone, and reorder or take out from a sticker's menu there", async () => {
    for (const call of [api.orderStickers, api.takeFromStickerPack]) call.mockImplementation(async () => took());
    open();
    expect(title()).toBe("Cats");
    for (const name of ["Dogs", "New pack", "Add pictures", "Back"]) expect(screen.queryByRole("button", { name })).toBeNull();
    await pick("Move later");
    expect(api.orderStickers).toHaveBeenCalledWith("p1", ["b", "a"]);
    fireEvent.click(screen.getByRole("button", { name: "Sticker 1" }));
    expect(Array.from(document.querySelectorAll(".ctx-item"), (item) => item.textContent)).toEqual(["Select", "Move later", "Take out of the pack"]);
    await act(async () => { fireEvent.click(screen.getByText("Take out of the pack")); });
    expect(api.takeFromStickerPack).toHaveBeenCalledWith("p1", ["b"]);
    expect(held()?.stickers).toHaveLength(3);
  });

  it("should group from a saved sticker's menu, and delete only after the question", async () => {
    for (const call of [api.addToStickerPack, api.removeStickers]) call.mockImplementation(async () => took());
    open(SAVED);
    await pick("Add to Dogs");
    expect(api.addToStickerPack).toHaveBeenCalledWith("p2", ["c"]);
    await pick("Delete");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(useConfirmStore.getState().options).toBeNull());
    expect(api.removeStickers).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await pick("Delete");
    await confirmDelete();
    expect(api.removeStickers).toHaveBeenCalledWith(["c"]);
    expect(held()?.stickers.map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("should fill a pack with saved stickers that are not in it, and come back to it", async () => {
    api.addToStickerPack.mockResolvedValueOnce({ success: false, httpStatus: 429 }).mockImplementation(async () => took());
    open();
    await press("Add stickers");
    expect(title()).toBe("Add to Cats");
    expect(shown()).toEqual(["/f/c"]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(true);
    await press("Sticker 1");
    await press("Add");
    expect(title()).toBe("Add to Cats");
    expect(screen.getByText("1 marked")).toBeTruthy();
    await press("Add");
    expect(api.addToStickerPack).toHaveBeenLastCalledWith("p1", ["c"]);
    expect(title()).toBe("Cats");
    expect(shown()).toEqual(["/f/a", "/f/b", "/f/c"]);
    await press("Add stickers");
    expect(screen.getByText("Everything you saved is in this pack already.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("should lead from a new pack's name to what goes into it, then to the pack", async () => {
    api.createStickerPack.mockImplementation(async () => took({ pack: { id: "p9", name: "Mine", sticker_ids: [] } }));
    open(SAVED);
    await press("New pack");
    fireEvent.change(screen.getByLabelText("Pack name"), { target: { value: "Mine" } });
    await press("Create");
    expect(title()).toBe("Add to Mine");
    await press("Back");
    expect(title()).toBe("Mine");
    await press("Back");
    expect(title()).toBe("My stickers");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("should take one step back on Escape, but close at once on the cross", async () => {
    open(SAVED);
    await press("Cats");
    await press("Add stickers");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(title()).toBe("Cats");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(title()).toBe("My stickers");
    expect(onClose).not.toHaveBeenCalled();
    await press("Cats");
    await press("✕");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("should show many files before it saves them, and save a few at once", async () => {
    pictures.readPicture.mockImplementation(async (file: File) => ({ moving: file }));
    open(SAVED);
    const files = (n: number) => Array.from({ length: n }, (_, i) => picture(`n${i}`));
    await act(async () => { fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files: files(10) } }); });
    expect(api.uploadSticker).toHaveBeenCalledTimes(10);
    expect(title()).toBe("My stickers");
    await act(async () => { fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files: files(11) } }); });
    expect(api.uploadSticker).toHaveBeenCalledTimes(10);
    expect(title()).toBe("Add pictures");
    expect(document.querySelectorAll(".sticker-import-grid .sticker-cell")).toHaveLength(11);
  });

  const confirmDelete = (name = "Delete") => act(async () => {
    fireEvent.click(within(document.querySelector<HTMLElement>(".modal-backdrop-confirm")!).getByRole("button", { name }));
  });
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

  it("should open Saved for editing with nothing on it but the stickers to mark", async () => {
    render(chat());
    openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Saved" }));
    await press("Edit");
    expect(title()).toBe("Edit");
    for (const name of ["Add pictures", "New pack", "Cats", "Back"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(shown()).toEqual(["/f/c", "/f/b", "/f/a"]);
    for (const name of ["Add to a pack", "Delete"]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  });

  it("should group what is marked into a pack, a new one too, say so and stay", async () => {
    api.addToStickerPack.mockImplementation(async () => took());
    api.createStickerPack.mockImplementation(async () => took({ pack: { id: "p9", name: "Mine", sticker_ids: [] } }));
    open(EDIT_SAVED);
    await press("Sticker 3");
    await press("Sticker 1");
    await press("Sticker 2");
    await press("Sticker 2");
    expect(title()).toBe("2 marked");
    await press("Add to a pack");
    await act(async () => { fireEvent.click(screen.getByText("Dogs")); });
    expect(api.addToStickerPack).toHaveBeenLastCalledWith("p2", ["c", "a"]);
    expect(toasts()).toEqual(["2 stickers added to Dogs"]);
    expect(title()).toBe("Edit");
    expect(shown()).toHaveLength(3);

    await press("Mark all");
    await press("Add to a pack");
    await act(async () => { fireEvent.click(document.querySelectorAll(".ctx-item")[2]); });
    fireEvent.change(screen.getByLabelText("Pack name"), { target: { value: "Mine" } });
    api.addToStickerPack.mockResolvedValueOnce({ success: false, httpStatus: 429 });
    await press("Create");
    expect(api.addToStickerPack).toHaveBeenLastCalledWith("p9", ["c", "b", "a"]);
    expect(title()).toBe("3 marked");
    await press("Add to a pack");
    await act(async () => { fireEvent.click(screen.getByText("Mine")); });
    expect(title()).toBe("Edit");
    expect(held()?.packs.find((p) => p.id === "p9")?.sticker_ids).toEqual(["c", "b", "a"]);
    expect(held()?.stickers).toHaveLength(3);
  });

  it("should delete what is marked after one question, and keep the marks when it does not work", async () => {
    api.removeStickers.mockResolvedValueOnce({ success: false, httpStatus: 429 }).mockImplementation(async () => took());
    open(EDIT_SAVED);
    await press("Mark all");
    await press("Sticker 2");
    await press("Delete");
    expect(document.querySelector(".modal-backdrop-confirm")?.textContent).toContain("Delete 2 stickers");
    await confirmDelete();
    expect(title()).toBe("2 marked");
    await press("Delete");
    await confirmDelete();
    expect(api.removeStickers).toHaveBeenLastCalledWith(["c", "a"]);
    expect(shown()).toEqual(["/f/b"]);
    expect(title()).toBe("Edit");
  });

  it("should lead to editing from a sticker's menu with that one marked, and leave the marks first on Escape", async () => {
    open(SAVED);
    await pick("Select");
    expect(title()).toBe("1 marked");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(title()).toBe("Edit");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(title()).toBe("My stickers");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("should take what is marked out of a pack, and leave it saved", async () => {
    api.takeFromStickerPack.mockImplementation(async () => took());
    open();
    await press("Select");
    await press("Sticker 2");
    await press("Take out of the pack");
    expect(api.takeFromStickerPack).toHaveBeenCalledWith("p1", ["b"]);
    expect(shown()).toEqual(["/f/a"]);
    expect(held()?.stickers).toHaveLength(3);
  });

  it("should delete a pack after a question that says its stickers stay, and go to them", async () => {
    api.deleteStickerPack.mockImplementation(async () => took());
    open();
    await press("Pack options");
    await act(async () => { fireEvent.click(screen.getByText("Delete pack")); });
    expect(document.querySelector(".modal-backdrop-confirm")?.textContent).toContain("stay in Saved");
    await confirmDelete("Delete pack");
    expect(api.deleteStickerPack).toHaveBeenCalledWith("p1");
    expect(shown()).toEqual(["/f/c", "/f/b", "/f/a"]);
  });

  it("should save a changed name when the field is left, and drop an empty one or one left on Escape", async () => {
    api.renameStickerPack.mockImplementation(async () => took());
    open();
    const rename = async (to: string) => {
      await press("Pack options");
      await act(async () => { fireEvent.click(screen.getByText("Rename")); });
      const name = screen.getByLabelText<HTMLInputElement>("Pack name");
      expect(document.activeElement).toBe(name);
      fireEvent.change(name, { target: { value: to } });
      return name;
    };
    const empty = await rename("  ");
    await act(async () => { fireEvent.blur(empty); });
    expect(title()).toBe("Cats");
    await rename("Dropped");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByLabelText("Pack name")).toBeNull();
    const name = await rename("Kittens");
    await act(async () => { fireEvent.blur(name); });
    expect(api.renameStickerPack.mock.calls).toEqual([["p1", "Kittens"]]);
    expect(title()).toBe("Kittens");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("should show everything saved after its pack is deleted on another device", async () => {
    open();
    act(() => useStickerStore.setState({ library: { ...library(), packs: library().packs.slice(1) } }));
    expect(title()).toBe("My stickers");
    expect(shown()).toEqual(["/f/c", "/f/b", "/f/a"]);
  });

  it("should drop every screen of a pack that is deleted on another device, with the way back to them", async () => {
    open(SAVED);
    await press("Cats");
    await press("Add stickers");
    act(() => useStickerStore.setState({ library: { ...library(), packs: library().packs.slice(1) } }));
    expect(title()).toBe("My stickers");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("should leave the cutting screen first on Escape, then close", async () => {
    open();
    pictures.readPicture.mockResolvedValueOnce(still(picture("large")));
    await choose(picture("large"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Cut the picture" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("on a phone", () => {
  const drawer = () => document.querySelector<HTMLElement>(".phone-picker-drawer");
  const cell = (n = 1) => within(drawer()!).getByRole("button", { name: `Sticker ${n}` });
  const openDrawer = () => {
    fireEvent.click(screen.getByTitle("Emoji"));
    fireEvent.click(screen.getByRole("tab", { name: "Sticker" }));
  };
  function hold(el: Element) {
    vi.useFakeTimers();
    fireEvent.touchStart(el, { touches: [{ clientX: 50, clientY: 50 }] });
    act(() => { vi.advanceTimersByTime(500); });
    vi.useRealTimers();
    return fireEvent.touchEnd(el, { touches: [], cancelable: true });
  }
  beforeEach(() => {
    calm = true;
    useUIStore.setState({ singleConversation: true });
  });

  it("should have stickers as a third tab of the drawer, without a search, only where they can be sent", () => {
    const { rerender } = render(chat());
    openDrawer();
    expect(within(drawer()!).queryByRole("button", { name: "Search emoji" })).toBeNull();
    expect(shown()).toEqual(["/f/b"]);
    rerender(chat({ sendSticker: undefined }));
    expect(screen.queryByRole("tab", { name: "Sticker" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Emoji", selected: true })).toBeTruthy();
  });

  it("should send every tap and stay open", async () => {
    render(chat());
    openDrawer();
    fireEvent.click(screen.getByRole("tab", { name: "Cats" }));
    fireEvent.click(cell(1));
    fireEvent.click(cell(2));
    fireEvent.click(cell(2));
    await act(async () => {});
    expect(sendSticker.mock.calls.map(([sent]) => sent.id)).toEqual(["a", "b", "b"]);
    expect(drawer()).not.toBeNull();
  });

  it("should turn the page on a swipe over the grid, but not on one over the packs", () => {
    render(chat());
    openDrawer();
    const swipe = (el: Element) => {
      fireEvent.touchStart(el, { touches: [{ clientX: 80, clientY: 120 }] });
      const to = { clientX: 200, clientY: 120 };
      fireEvent.touchMove(el, { touches: [to] });
      fireEvent.touchEnd(el, { touches: [], changedTouches: [to] });
    };
    swipe(document.querySelector(".sticker-tab-row")!);
    expect(screen.getByRole("tab", { name: "Sticker", selected: true })).toBeTruthy();
    swipe(document.querySelector(".sticker-grid")!);
    expect(screen.getByRole("tab", { name: "GIF", selected: true })).toBeTruthy();
  });

  it("should show a held sticker large to group, send nothing, and keep the drawer under it", async () => {
    api.addToStickerPack.mockImplementation(async () => took());
    render(chat());
    openDrawer();
    expect(hold(cell())).toBe(false);
    const sheet = within(screen.getByRole("dialog", { name: "Sticker" }));
    // It is in Cats already, and was not pressed there.
    expect(sheet.queryByRole("button", { name: "Add to Cats" })).toBeNull();
    expect(sheet.queryByRole("button", { name: "Take out of the pack" })).toBeNull();
    await act(async () => { fireEvent.click(sheet.getByRole("button", { name: "Add to Dogs" })); });
    expect(api.addToStickerPack).toHaveBeenCalledWith("p2", ["b"]);
    expect(sendSticker).not.toHaveBeenCalled();
    expect(drawer()).not.toBeNull();
  });

  it("should delete a held sticker only after the question, and leave one step at a time on Back", async () => {
    api.removeStickers.mockImplementation(async () => took());
    render(chat());
    openDrawer();
    fireEvent.click(screen.getByRole("tab", { name: "Cats" }));
    hold(cell());
    expect(screen.getByRole("button", { name: "Take out of the pack" })).toBeTruthy();
    act(() => { handleBack(); });
    expect(screen.queryByRole("dialog", { name: "Cats" })).toBeNull();
    expect(drawer()).not.toBeNull();
    hold(cell());
    fireEvent.click(within(screen.getByRole("dialog", { name: "Cats" })).getByRole("button", { name: "Delete" }));
    expect(api.removeStickers).not.toHaveBeenCalled();
    const question = document.querySelector<HTMLElement>(".modal-backdrop-confirm")!;
    await act(async () => { fireEvent.click(within(question).getByRole("button", { name: "Delete" })); });
    expect(api.removeStickers).toHaveBeenCalledWith(["a"]);
    act(() => { handleBack(); });
    expect(drawer()).toBeNull();
  });

  it("should open a pack as a sheet in place of the drawer, ask where a picture comes from, and go back by steps", async () => {
    render(chat());
    openDrawer();
    fireEvent.click(screen.getByRole("tab", { name: "Cats" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Edit" })); });
    expect(drawer()).toBeNull();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Cats" })).getByRole("button", { name: "Add stickers" }));
    const sheet = screen.getByRole("dialog", { name: "Add to Cats" });
    expect(sheet.closest(".mobile-bottom-sheet.open")).toBeTruthy();
    const opened: (string | null)[] = [];
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      opened.push(this.getAttribute("capture"));
    });
    for (const source of ["Gallery", "Camera"]) {
      fireEvent.click(within(sheet).getByRole("button", { name: "Add pictures" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "Add pictures" })).getByRole("button", { name: source }));
    }
    click.mockRestore();
    expect(opened).toEqual([null, "environment"]);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    act(() => { handleBack(); });
    const pack = screen.getByRole("dialog", { name: "Cats" });
    fireEvent.click(within(pack).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should save a received sticker from its long press as well as from a tap", async () => {
    const received = message("m1", { sticker: sticker("x") });
    render(chat({ messages: [received] }));
    fireEvent.click(document.querySelector("button.msg-sticker")!);
    expect(screen.getByRole("dialog", { name: "Sticker" }).closest(".mobile-bottom-sheet.open")).toBeTruthy();
    act(() => { handleBack(); });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 768px"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    cleanup();
    render(chat({ messages: [received] }));
    hold(document.querySelector("#msg-m1 .msg")!);
    api.saveSticker.mockImplementation(async () => took({ sticker: sticker("x") }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save to my stickers" })); });
    expect(api.saveSticker).toHaveBeenCalledWith({ kind: "dm", message_id: "m1" });
    expect(toasts()).toEqual(["Saved to your stickers"]);
  });
});
