/** The photo editor between the camera and the message: what hands do to a photo, and what is sent. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../native/shotCamera", async (load) => ({ ...await load<typeof import("../../native/shotCamera")>(), hasShotCamera: () => true }));
const files = vi.hoisted(() => ({ openPhoto: vi.fn(), finishPhoto: vi.fn() }));
vi.mock("../../utils/photoFile", () => files);
const stamps = vi.hoisted(() => ({ emojiStamp: vi.fn(), stickerStamp: vi.fn() }));
vi.mock("../../utils/photoStamps", () => stamps);
vi.mock("../shared/EmojiPicker", () => ({ default: ({ onSelect }: { onSelect: (emoji: string) => void }) => <button onClick={() => onSelect("🎉")}>party</button> }));
vi.mock("../stickers/StickerPicker", () => ({
  default: ({ onSelect }: { onSelect: (sticker: unknown) => void }) => <button onClick={() => onSelect({ id: "st", file_url: "/st.webp" })}>cat</button>,
}));

import i18n from "../../i18n";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import { ChatContext, type ChatContextValue } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useConfirmStore } from "../../stores/confirmStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useRoleStore } from "../../stores/roleStore";
import { useShotCameraStore, type ShotResult } from "../../stores/shotCameraStore";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import type { MemberWithRoles, User } from "../../types";
import { handleBack } from "../../utils/backStack";
import type { Edit } from "../../utils/photoEdit";
import MessageInput from "../chat/MessageInput";

// jsdom has no PointerEvent; the editor only needs a mouse event that says which finger it is.
class FakePointer extends MouseEvent {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  constructor(type: string, init: MouseEventInit, id: number) { super(type, init); this.pointerId = id; this.isPrimary = id === 1; }
}

const members = [{ id: "c1", username: "can", display_name: null, roles: [] }] as unknown as MemberWithRoles[];
const sendMessage = vi.fn<ChatContextValue["sendMessage"]>();
const openCamera = vi.fn();
const settle = () => act(() => vi.advanceTimersByTimeAsync(20));
const photo = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const editor = () => screen.queryByRole("dialog", { name: "Edit photo" });
/** Of the editor while it is open: the chat goes on under it. */
const button = (name: string) => within(editor() ?? document.body).getByRole<HTMLButtonElement>("button", { name });
const press = async (name: string) => { fireEvent.click(button(name)); await settle(); };
const stage = () => document.querySelector(".photo-stage")!;
const caption = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Add a caption" });
const toasts = () => useToastStore.getState().toasts.map((t) => t.message);

/** Photos of 400 by 800, shown at half their size from the corner of the window: places are in the photo's pixels. */
const pointer = (type: string, x: number, y: number, id = 1) =>
  fireEvent(stage(), new FakePointer(type, { bubbles: true, button: 0, clientX: x / 2, clientY: y / 2 }, id));
async function drag(...points: [number, number][]) {
  pointer("pointerdown", ...points[0]);
  for (const point of points.slice(1)) pointer("pointermove", ...point);
  pointer("pointerup", ...points[points.length - 1]);
  await settle();
}

async function shoot(result: Partial<ShotResult>, over: Partial<ChatContextValue> = {}) {
  const value = {
    mode: "channel", channelId: "ch", channelName: "general", serverId: "s", members, canSend: true, sendMessage, sendSticker: vi.fn(), sendTyping: vi.fn(),
    setReplyingTo: vi.fn(), replyingTo: null, addFilesRef: { current: null }, messages: [], ...over,
  } as unknown as ChatContextValue;
  render(<ChatContext.Provider value={value}>
    <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <MessageInput openSearch={vi.fn()} />
    </ChatCommandActionsProvider>
  </ChatContext.Provider>);
  openCamera.mockResolvedValueOnce({ files: [], system: false, ...result });
  await press("Attach file");
  await press("Camera");
}
/** What the photo's file is made from, by its name. */
async function sentEdits(): Promise<Record<string, Edit>> {
  await press("Send");
  return Object.fromEntries(files.finishPhoto.mock.calls.map(([file, , edit]) => [file.name, edit]));
}
const sentFiles = () => sendMessage.mock.calls.map(([, sent]) => sent?.map((file) => file.name));

beforeEach(async () => {
  vi.useFakeTimers();
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  sendMessage.mockReset().mockResolvedValue(true);
  openCamera.mockReset();
  files.openPhoto.mockReset().mockImplementation(async () => ({ width: 400, height: 800, close: vi.fn() }));
  files.finishPhoto.mockReset().mockImplementation(async (file: File) => new File(["done"], `done-${file.name}`, { type: file.type }));
  stamps.emojiStamp.mockReset().mockReturnValue({ picture: {}, width: 100, height: 50 });
  stamps.stickerStamp.mockReset().mockResolvedValue({ picture: {}, width: 100, height: 100 });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("Path2D", class {});
  const nothing = () => {};
  const board = (canvas: HTMLCanvasElement) => new Proxy({}, {
    get: (_, key) => (key === "canvas" ? canvas : key === "measureText" ? (text: string) => ({ width: text.length * 10 }) : nothing), set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) { return board(this) as never; });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,");
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.classList.contains("photo-bin") ? new DOMRect(80, 350, 40, 40) : new DOMRect(0, 0, 200, 400);
  });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:v", revokeObjectURL: vi.fn() }));
  useShotCameraStore.setState({ open: openCamera });
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useUIStore.setState({ singleConversation: false });
  useMobileStore.setState({ drafts: {} });
  useMemberStore.setState({ membersByServer: { s: members } });
  useRoleStore.setState({ rolesByServer: { s: [] } });
  useStickerStore.setState({ available: true });
  useToastStore.setState({ toasts: [] });
  useConfirmStore.setState({ options: null, resolver: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("sending", () => {
  it("should open on what the camera took, and send it with the caption as one message", async () => {
    await shoot({ files: [photo("a.jpg"), photo("b.jpg")] });
    expect(within(editor()!).getByText("#general")).toBeInTheDocument();
    fireEvent.change(caption(), { target: { value: "look at this" } });
    await press("Send");
    expect(sendMessage.mock.calls.map(([text]) => text)).toEqual(["look at this"]);
    expect(sentFiles()).toEqual([["done-a.jpg", "done-b.jpg"]]);
    expect(editor()).toBeNull();
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.queryByText("done-a.jpg")).toBeNull();
  });

  it("should mention who was picked in the caption", async () => {
    await shoot({ files: [photo("a.jpg")] });
    const field = caption();
    fireEvent.change(field, { target: { value: "hi @ca" } });
    fireEvent.mouseDown(document.querySelector(".photo-screen .mention-item")!);
    await settle();
    expect(field).toHaveValue("hi @can ");
    await press("Send");
    expect(sendMessage.mock.lastCall?.[0]).toBe("hi <@c1>");
  });

  it("should leave the photos and the caption in the message field when they could not be sent", async () => {
    sendMessage.mockResolvedValue(false);
    await shoot({ files: [photo("a.jpg")] });
    fireEvent.change(caption(), { target: { value: "keep me" } });
    await press("Send");
    expect(editor()).toBeNull();
    expect(screen.getByRole("textbox")).toHaveValue("keep me");
    sendMessage.mockResolvedValue(true);
    await press("Send");
    expect(sentFiles()).toEqual([["done-a.jpg"], ["done-a.jpg"]]);
  });

  it("should stay open and say so when a photo cannot be prepared", async () => {
    files.finishPhoto.mockResolvedValue(null);
    await shoot({ files: [photo("a.jpg")] });
    await press("Send");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(editor()).toBeInTheDocument();
    expect(toasts()).toEqual(["The photo could not be prepared. Please try again."]);
  });

  it("should send a video, and a photo it cannot open, as they are", async () => {
    files.openPhoto.mockRejectedValue(new Error("unknown format"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await shoot({ files: [new File(["v"], "v.mp4", { type: "video/mp4" }), photo("odd.heic")] });
    expect(screen.queryByRole("button", { name: "Draw" })).toBeNull();
    await press("Photo 2");
    expect(screen.getByText("This photo cannot be shown here. It is sent as it is.")).toBeInTheDocument();
    await press("Send");
    expect(sentFiles()).toEqual([["v.mp4", "odd.heic"]]);
    expect(files.finishPhoto).not.toHaveBeenCalled();
  });
});

describe("leaving", () => {
  it("should ask before photos are thrown away, by the cross and by Back", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await act(async () => { handleBack(); });
    expect(useConfirmStore.getState().options).not.toBeNull();
    await act(async () => { useConfirmStore.getState().cancel(); });
    expect(editor()).toBeInTheDocument();
    await press("Close");
    await act(async () => { useConfirmStore.getState().confirm(); });
    expect(editor()).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("should step out of a tool first", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    await act(async () => { handleBack(); });
    expect(useConfirmStore.getState().options).toBeNull();
    expect(button("Crop and turn")).toBeInTheDocument();
  });
});

describe("the strip", () => {
  it("should take more from the camera while the message has room, and drop one", async () => {
    await shoot({ files: [photo("a.jpg")] });
    openCamera.mockResolvedValueOnce({ files: [photo("b.jpg"), photo("c.jpg")], system: false });
    await press("Add photos or videos");
    expect(openCamera.mock.lastCall?.[0]).toMatchObject({ maxFiles: 9 });
    expect(button("Photo 2")).toHaveAttribute("aria-pressed", "true");
    await press("Remove");
    await press("Send");
    expect(sentFiles()).toEqual([["done-a.jpg", "done-c.jpg"]]);
  });

  it("should offer no more once the message is full", async () => {
    await shoot({ files: Array.from({ length: 10 }, (_, i) => photo(`${i}.jpg`)) });
    expect(screen.queryByRole("button", { name: "Add photos or videos" })).toBeNull();
  });
});

describe("working on a photo", () => {
  it("should draw in the photo's own pixels, and take lines back one at a time", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    fireEvent.click(screen.getByRole("radio", { name: "Marker" }));
    await drag([100, 100], [200, 300]);
    await drag([10, 10], [50, 50]);
    await press("Undo");
    await press("Done");
    const { "a.jpg": edit } = await sentEdits();
    expect(edit.strokes).toEqual([{ tool: "marker", color: "#ff3b30", width: 16, points: [{ x: 100, y: 100 }, { x: 200, y: 300 }] }]);
  });

  it("should keep every step of a hand that is quicker than the screen", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    pointer("pointerdown", 0, 0);
    act(() => { for (const x of [20, 40, 60]) pointer("pointermove", x, 0); });
    pointer("pointerup", 60, 0);
    await press("Done");
    expect((await sentEdits())["a.jpg"].strokes[0].points.map((p) => p.x)).toEqual([0, 20, 40, 60]);
  });

  it("should not keep a line that a second finger or the system broke off", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    pointer("pointerdown", 100, 100);
    pointer("pointerdown", 200, 200, 2);
    pointer("pointerup", 200, 200, 2);
    pointer("pointerup", 100, 100);
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 200, 200);
    pointer("pointercancel", 200, 200);
    await press("Done");
    expect((await sentEdits())["a.jpg"].strokes).toEqual([]);
  });

  it("should write on the photo, open the text again with a tap and take away an emptied one", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Text");
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Text" });
    fireEvent.change(field(), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("radio", { name: "Colour 5" }));
    await press("Done");
    await drag([200, 400]);
    expect(field()).toHaveValue("Hello");
    fireEvent.change(field(), { target: { value: "Bye" } });
    // Back keeps it as well.
    await act(async () => { handleBack(); });
    await drag([200, 400]);
    expect(field()).toHaveValue("Bye");
    fireEvent.change(field(), { target: { value: " " } });
    await press("Done");
    await press("Undo");
    const { "a.jpg": edit } = await sentEdits();
    expect(edit.items).toEqual([expect.objectContaining({ kind: "text", text: "Bye", color: "#ffd60a", x: 200, y: 400, size: 64 })]);
  });

  it("should move what is held, turn and grow it with two fingers, and drop it in the bin", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Emoji and stickers");
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    await settle();
    fireEvent.click(screen.getByText("party"));
    await settle();
    await drag([200, 400], [100, 300]);
    pointer("pointerdown", 100, 300);
    pointer("pointerdown", 200, 300, 2);
    pointer("pointermove", 100, 500, 2);
    pointer("pointerup", 100, 500, 2);
    pointer("pointerup", 100, 300);
    await settle();
    await drag([100, 300], [200, 740]);
    // The last one threw it away.
    await press("Undo");
    const [item] = (await sentEdits())["a.jpg"].items;
    const near = (value: number): number => expect.closeTo(value, 5);
    expect(item).toMatchObject({ kind: "stamp", x: near(100), y: near(300), scale: near(2), turn: near(Math.PI / 2), width: near(144) });
  });

  it("should put a sticker that arrives late on the photo it was picked for, over what was done meanwhile", async () => {
    let arrive!: (picture: unknown) => void;
    stamps.stickerStamp.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    await shoot({ files: [photo("a.jpg"), photo("b.jpg")] });
    await press("Emoji and stickers");
    fireEvent.click(screen.getByText("cat"));
    await press("Draw");
    await drag([10, 10], [50, 50]);
    await press("Done");
    await press("Photo 2");
    await act(async () => arrive({ picture: {}, width: 10, height: 10 }));
    const edits = await sentEdits();
    expect([edits["a.jpg"].strokes.length, edits["a.jpg"].items.length, edits["b.jpg"].items.length]).toEqual([1, 1, 0]);
  });

  it("should say so when a sticker cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stamps.stickerStamp.mockRejectedValue(new Error("offline"));
    await shoot({ files: [photo("a.jpg")] });
    await press("Emoji and stickers");
    fireEvent.click(screen.getByText("cat"));
    await settle();
    expect(toasts()).toEqual(["The sticker could not be loaded. Please try again."]);
  });

  it("should offer no stickers where the conversation takes none", async () => {
    await shoot({ files: [photo("a.jpg")] }, { sendSticker: undefined });
    await press("Emoji and stickers");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("should crop, turn and mirror as one step, and leave everything on Cancel", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Crop and turn");
    await press("Turn");
    await press("Cancel");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await press("Crop and turn");
    fireEvent.click(screen.getByRole("radio", { name: "1:1" }));
    await press("Turn");
    await press("Mirror");
    await press("Done");
    await press("Undo");
    expect(button("Undo")).toBeDisabled();
    await press("Redo");
    const { look } = (await sentEdits())["a.jpg"];
    expect(look).toMatchObject({ quarter: 3, mirrored: true, crop: { width: 400, height: 400 } });
  });

  it("should keep new text upright on a turned photo", async () => {
    await shoot({ files: [photo("a.jpg")] });
    await press("Crop and turn");
    await press("Turn");
    await press("Done");
    await press("Text");
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "Hi" } });
    await press("Done");
    const [item] = (await sentEdits())["a.jpg"].items;
    expect(item.turn).toBeCloseTo(-Math.PI / 2);
  });
});
