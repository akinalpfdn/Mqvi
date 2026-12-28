/** Stickers as the user meets them: picking, sending, reading, saving and making them. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { ChatContext, type ChatContextValue, type ChatMessage } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useConfirmStore } from "../../stores/confirmStore";
import { resetOutbox, useOutboxStore } from "../../stores/outboxStore";
import { resetUserState } from "../../stores/shared/resetUserState";
import { previewOf } from "../../stores/shared/dmPreview";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import type { DMMessage, MessageSticker, Sticker, StickerLibrary, User } from "../../types";
import MessageInput from "../chat/MessageInput";
import MessageList from "../chat/MessageList";
import ConfirmDialog from "../shared/ConfirmDialog";
import StickerPacksModal from "./StickerPacksModal";

const api = vi.hoisted(() => ({
  getStickers: vi.fn(), createStickerPack: vi.fn(), renameStickerPack: vi.fn(), deleteStickerPack: vi.fn(),
  orderStickerPacks: vi.fn(), orderStickers: vi.fn(), uploadSticker: vi.fn(), saveSticker: vi.fn(),
  moveSticker: vi.fn(), removeSticker: vi.fn(),
}));
vi.mock("../../api/stickers", () => api);
const pictures = vi.hoisted(() => ({ readPicture: vi.fn(), encodeSticker: vi.fn() }));
vi.mock("../../utils/stickerImage", () => pictures);
vi.mock("../../hooks/useUserBadges", () => ({ useUserBadges: () => [] }));

const me = { id: "me", username: "Ada" } as User;
const bob = { id: "bob", username: "Mert" } as User;
const sticker = (id: string, over: Partial<Sticker> = {}): Sticker => ({ id, file_url: `/f/${id}`, width: 100, height: 50, animated: false, ...over });
const library = (): StickerLibrary => ({
  packs: [{ id: "p1", name: "Cats", stickers: ["a", "b"].map((id) => sticker(id)) }, { id: "p2", name: "Dogs", stickers: [] }],
  recent: ["b"],
  limits: { max_edge: 512, min_edge: 16, max_bytes: 1, max_animated_bytes: 1, max_duration_ms: 1, max_per_pack: 100, max_packs: 20, max_per_user: 500 },
});
const ok = <T,>(data?: T) => ({ success: true, httpStatus: 200, data });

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
  api.getStickers.mockImplementation(async () => ok(library()));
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
  it("should open on the recent ones and show each pack under its tab", () => {
    render(chat());
    openPicker();
    expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Recently used", "Cats", "Dogs"]);
    expect(shown()).toEqual(["/f/b"]);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Recently used" }), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Cats", selected: true }));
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
    expect(sendSticker.mock.calls).toEqual([[sticker("b"), "parent"]]);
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

  it("should wait while a group is still sending files, rather than take a sticker and drop it", async () => {
    let sent!: (ok: boolean) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => { sent = resolve; }));
    render(chat({ mode: "group", sendsInBackground: false }));
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "hi" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Stickers" });
    expect(button.disabled).toBe(true);
    await act(async () => sent(true));
    expect(button.disabled).toBe(false);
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

  it("should lead a user without packs to making one", async () => {
    useStickerStore.setState({ library: { ...library(), packs: [], recent: [] } });
    api.getStickers.mockResolvedValue(ok({ ...library(), packs: [], recent: [] }));
    api.createStickerPack.mockResolvedValue(ok({ id: "p9", name: "Mine", stickers: [] }));
    render(chat());
    openPicker();
    fireEvent.click(screen.getByText("New pack"));
    fireEvent.change(screen.getByLabelText("Pack name"), { target: { value: " Mine " } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create" })); });
    expect(api.createStickerPack).toHaveBeenCalledWith("Mine");
    expect((screen.getByLabelText("Pack name") as HTMLInputElement).value).toBe("Mine");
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
      packs: [{ id: "p1", name: "Cats", stickers: [sticker("a", { animated: true }), sticker("b")] }] } });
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
      packs: [{ id: "p1", name: "Cats", stickers: [sticker("a", { animated: true }), sticker("b")] }] } });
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

  it("should leave a mark in place of one an admin removed or whose file cannot be loaded", () => {
    const { rerender } = render(chat({ messages: [received({ file_url: "", removed: true })] }));
    expect(screen.getByRole("img", { name: "This sticker was removed" })).toBeTruthy();
    expect(menu()).not.toContain("Save to my stickers");
    rerender(chat({ messages: [received()] }));
    fireEvent.error(document.querySelector(".msg-sticker img")!);
    expect(document.querySelector(".msg-sticker .sticker-missing")).toBeTruthy();
    rerender(chat({ messages: [received({ file_url: "/f/x?newer" })] }));
    expect(document.querySelector(".msg-sticker img")?.getAttribute("src")).toBe("/f/x?newer");
  });

  it.each(["channel", "dm", "group"] as const)("should be saved from a %s message by naming that message", async (mode) => {
    api.saveSticker.mockResolvedValue(ok(sticker("x")));
    render(chat({ mode, messages: [received()] }));
    fireEvent.click(document.querySelector("button.msg-sticker")!);
    const card = within(document.querySelector<HTMLElement>(".sticker-card")!);
    await act(async () => { fireEvent.click(card.getByRole("button", { name: "Dogs" })); });
    expect(api.saveSticker).toHaveBeenCalledWith("p2", { kind: mode, message_id: "m1" });
    expect(card.getByRole("status").textContent).toContain("Dogs");
  });

  it("should say when it is already kept", () => {
    render(chat({ messages: [message("m1", { sticker: sticker("a") })] }));
    fireEvent.click(document.querySelector("button.msg-sticker")!);
    expect(within(document.querySelector<HTMLElement>(".sticker-card")!).getByRole("status").textContent).toContain("Cats");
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

describe("the pack editor", () => {
  const picture = (name: string) => new File([name], name, { type: "image/png" });
  const choose = (...files: File[]) => act(async () => {
    fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files } });
  });
  const onClose = vi.fn();
  const open = () => render(<><StickerPacksModal packId="p1" onClose={onClose} /><ConfirmDialog /></>);

  beforeEach(() => {
    api.uploadSticker.mockImplementation(async (_pack: string, blob: File) => ok(sticker(blob.name ?? "framed")));
    pictures.encodeSticker.mockResolvedValue(new Blob(["small"]));
  });

  const still = (file: File, over = {}) => ({ still: file, width: 400, height: 200, fits: false, ...over });

  it("should add a moving picture as it is, and ask how to cut a single still one", async () => {
    open();
    const moving = picture("moving");
    pictures.readPicture.mockResolvedValueOnce({ moving });
    await choose(moving);
    expect(api.uploadSticker).toHaveBeenCalledWith("p1", moving);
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

  it("should stop asking once the pack is full", async () => {
    open();
    pictures.readPicture.mockImplementation(async (file: File) => ({ moving: file }));
    api.uploadSticker.mockResolvedValue({ success: false, httpStatus: 400, code: "sticker_pack_full" });
    await choose(...Array.from({ length: 30 }, (_, i) => picture(String(i))));
    expect(api.uploadSticker.mock.calls.length).toBeLessThan(5);
    expect(toasts()).toEqual(["30 pictures were not added. This pack is full."]);
  });

  it("should take dropped and pasted pictures without the chat behind it seeing them", async () => {
    const behind = vi.fn();
    render(<div onDrop={behind}><StickerPacksModal packId="p1" onClose={onClose} /></div>);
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

  it("should move and reorder from a sticker's menu, and delete only after the question", async () => {
    for (const call of [api.moveSticker, api.orderStickers, api.removeSticker]) call.mockResolvedValue(ok());
    open();
    const pick = async (label: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Sticker 1" }));
      await act(async () => { fireEvent.click(screen.getByText(label)); });
    };
    await pick("Move later");
    expect(api.orderStickers).toHaveBeenCalledWith("p1", ["b", "a"]);
    await pick("Move to Dogs");
    expect(api.moveSticker).toHaveBeenCalledWith("p1", "b", "p2");
    await pick("Delete");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(useConfirmStore.getState().options).toBeNull());
    expect(api.removeSticker).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await pick("Delete");
    const question = document.querySelector<HTMLElement>(".modal-backdrop-confirm")!;
    await act(async () => { fireEvent.click(within(question).getByRole("button", { name: "Delete" })); });
    expect(api.removeSticker).toHaveBeenCalledWith("p1", "a");
  });

  it("should save a changed name when the field is left, and put back an empty one", async () => {
    api.renameStickerPack.mockResolvedValue(ok());
    open();
    const name = screen.getByLabelText<HTMLInputElement>("Pack name");
    fireEvent.change(name, { target: { value: "  " } });
    await act(async () => { fireEvent.blur(name); });
    expect(name.value).toBe("Cats");
    fireEvent.change(name, { target: { value: "Kittens" } });
    await act(async () => { fireEvent.blur(name); });
    expect(api.renameStickerPack.mock.calls).toEqual([["p1", "Kittens"]]);
  });

  it("should go to a new pack after its own is deleted here or on another device", async () => {
    open();
    act(() => useStickerStore.setState({ library: { ...library(), packs: library().packs.slice(1) } }));
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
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
