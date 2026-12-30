/** The photo editor between the camera and the message: what hands do to a photo, and what is sent. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../native/shotCamera", async (load) => ({ ...await load<typeof import("../../native/shotCamera")>(), hasShotCamera: () => true }));
const files = vi.hoisted(() => ({ openPhoto: vi.fn(), finishPhoto: vi.fn(), withoutPlace: vi.fn(async (file: File) => file) }));
vi.mock("../../utils/photoFile", () => files);
const phone = vi.hoisted(() => ({
  probe: vi.fn(), render: vi.fn(), addFrame: vi.fn<(frame: { ms: number }) => Promise<{ path: string }>>(async () => ({ path: "/shots/cat.frames" })), copy: vi.fn(), cancel: vi.fn(), discard: vi.fn(), progress: undefined as undefined | ((event: { part: number }) => void), read: [] as string[],
}));
vi.mock("@capacitor/core", async (load) => {
  const real = await load<typeof import("@capacitor/core")>();
  return {
    ...real,
    registerPlugin: (name: string) => (name === "VideoEdit"
      ? { ...phone, addListener: async (_: string, tell: typeof phone.progress) => { phone.progress = tell; return { remove: async () => {} }; } }
      : name === "ShotCamera" ? { discard: phone.discard } : real.registerPlugin(name)),
  };
});
const picker = vi.hoisted(() => ({ supportsNativePicker: vi.fn<(kind?: string) => boolean>(), pickNative: vi.fn(), releaseNativeFile: vi.fn() }));
vi.mock("../../utils/nativePicker", async (load) => ({ ...await load<typeof import("../../utils/nativePicker")>(), ...picker }));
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
import { resetComposerSends } from "../../stores/composerSendStore";
import { resetPhotoSessions, usePhotoSessionStore } from "../../stores/photoSessionStore";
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

function conversation(over: Partial<ChatContextValue> = {}) {
  const value = {
    mode: "channel", channelId: "ch", channelName: "general", serverId: "s", members, canSend: true, sendMessage, sendSticker: vi.fn(), sendTyping: vi.fn(),
    setReplyingTo: vi.fn(), replyingTo: null, addFilesRef: { current: null }, messages: [], ...over,
  } as unknown as ChatContextValue;
  return <ChatContext.Provider value={value}>
    <ChatCommandActionsProvider value={{ sendPresenceUpdate: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn() }}>
      <MessageInput openSearch={vi.fn()} />
    </ChatCommandActionsProvider>
  </ChatContext.Provider>;
}
const compose = (over: Partial<ChatContextValue> = {}) => render(conversation(over));
async function shoot(result: Partial<ShotResult>, over: Partial<ChatContextValue> = {}) {
  const view = compose(over);
  openCamera.mockResolvedValueOnce({ files: [], system: false, ...result });
  await press("Attach file");
  await press("Camera");
  return { go: async (to: Partial<ChatContextValue> = {}) => { view.rerender(conversation(to)); await settle(); } };
}
/** What the photo's file is made from, by its name. */
async function sentEdits(): Promise<Record<string, Edit>> {
  await press("Send");
  return Object.fromEntries(files.finishPhoto.mock.calls.map(([file, , edit]) => [file.name, edit]));
}
const sentFiles = () => sendMessage.mock.calls.map(([, sent]) => sent?.map((file) => file.name));

beforeEach(async () => {
  vi.useFakeTimers();
  // Before the mocks are cleared: it lets go of what an earlier test left waiting.
  resetComposerSends();
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  sendMessage.mockReset().mockResolvedValue(true);
  openCamera.mockReset();
  picker.supportsNativePicker.mockReset().mockReturnValue(false);
  picker.pickNative.mockReset().mockResolvedValue({ media: [], skipped: [], oversized: [], surplus: [] });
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
  resetPhotoSessions();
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
  it("should keep those in the editor that the message has no room for", async () => {
    await shoot({ files: Array.from({ length: 10 }, (_, i) => photo(`${i}.jpg`)) });
    // As when some come back from a send that failed.
    act(() => usePhotoSessionStore.getState().add(Object.keys(usePhotoSessionStore.getState().sessions)[0], [photo("10.jpg"), photo("11.jpg")]));
    await settle();
    await press("Send");
    // Not even made: a video would take its time.
    expect(files.finishPhoto).toHaveBeenCalledTimes(10);
    expect(sentFiles()[0]).toHaveLength(10);
    expect(toasts()).toHaveLength(1);
    expect(editor()).toBeInTheDocument();
    await press("Send");
    expect(sentFiles()[1]).toEqual(["done-10.jpg", "done-11.jpg"]);
  });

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

describe("a video of the phone", () => {
  const MB = 1024 * 1024;
  const film = (over = {}) => ({ path: "/shots/v.mp4", name: "video-1.mp4", size: 10, mimeType: "video/mp4", from: "camera" as const, ...over });
  const facts = { width: 1080, height: 1920, durationMs: 20_000, hasSound: true, isPlain: true, frames: ["f1", "f2"], poster: "p" };
  const job = () => phone.render.mock.lastCall![0];
  const slider = (name: string) => screen.getByRole("slider", { name });
  const strip = (type: string, x: number, on: Element = document.querySelector(".photo-frames")!) => fireEvent(on, new FakePointer(type, { bubbles: true, button: 0, clientX: x }, 1));

  beforeEach(() => {
    phone.read = [];
    phone.probe.mockReset().mockResolvedValue(facts);
    phone.render.mockReset().mockResolvedValue({ path: "/shots/made.mp4", size: 4, mimeType: "video/mp4" });
    phone.copy.mockReset().mockResolvedValue({ path: "/shots/copy.mp4", size: 4, mimeType: "video/mp4" });
    phone.cancel.mockReset().mockResolvedValue(undefined);
    phone.discard.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("Image", class extends Image { decode = async () => {}; });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"], { type: "image/png" })));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      phone.read.push(url.replace(/^.*(?=\/shots)/, ""));
      return { ok: true, status: 200, blob: async () => new Blob(["x".repeat(url.includes("made") || url.includes("copy") ? 4 : 10)]) };
    }));
  });

  it("should send the camera's own untouched video as it is, and take it off the phone after", async () => {
    await shoot({ files: [film()] });
    expect(screen.getByText("0:20 · 1080p · 10 B")).toBeInTheDocument();
    await press("Send");
    expect(sentFiles()).toEqual([["video-1.mp4"]]);
    expect([phone.render, phone.copy].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/v.mp4" }]]);
  });

  it("should take the place out of one from the gallery, and write anew what not everyone can play", async () => {
    await shoot({ files: [film({ from: "gallery", name: "IMG_1.MOV" })] });
    await press("Send");
    expect(phone.read).toEqual(["/shots/copy.mp4"]);
    expect(sentFiles()).toEqual([["IMG_1.mp4"]]);
    // The picker's one may be a copy too: the phone knows, and leaves the gallery's own alone.
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/copy.mp4" }], [{ path: "/shots/v.mp4" }]]);
    cleanup();
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    await shoot({ files: [film({ from: "gallery" })] });
    await press("Send");
    expect(job()).toMatchObject({ startMs: 0, endMs: 20_000, sound: true, width: 1080, height: 1920, matrix: [1, 0, 0, 1, 0, 0], layers: [] });
  });

  it("should shorten it by its ends as one step each, and mute it", async () => {
    await shoot({ files: [film()] });
    strip("pointerdown", 0, slider("Beginning"));
    for (const x of [20, 50]) strip("pointermove", x);
    strip("pointerup", 50);
    await settle();
    expect(slider("Beginning")).toHaveAttribute("aria-valuenow", "5000");
    strip("pointerdown", 200, slider("End"));
    // Past the beginning: a second is left.
    strip("pointermove", 10);
    strip("pointerup", 10);
    await settle();
    expect(slider("End")).toHaveAttribute("aria-valuenow", "6000");
    await press("Undo");
    await press("Without sound");
    await press("Send");
    expect(job()).toMatchObject({ startMs: 5000, endMs: 20_000, sound: false });
  });

  it("should draw what stands still as one picture and hand over a moving sticker by its frames", async () => {
    const image = { duration: 120_000, displayWidth: 100, displayHeight: 100, close: vi.fn() };
    vi.stubGlobal("ImageDecoder", class {
      completed = Promise.resolve();
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 2 } };
      decode = async () => ({ image });
      close = vi.fn();
    });
    const moving = new Blob(["gif"], { type: "image/gif" });
    moving.arrayBuffer = async () => new ArrayBuffer(3);
    stamps.stickerStamp.mockResolvedValue({ picture: {}, width: 100, height: 100, moving });
    await shoot({ files: [film()] });
    await press("Draw");
    await drag([10, 10], [50, 50]);
    await press("Done");
    await press("Emoji and stickers");
    fireEvent.click(screen.getByText("cat"));
    await settle();
    expect(document.querySelectorAll(".photo-moving")).toHaveLength(1);
    await press("Send");
    vi.useRealTimers();
    await vi.waitFor(() => expect(phone.render).toHaveBeenCalled());
    const [still, sticker] = job().layers;
    expect(still).toEqual({ data: btoa("png") });
    const near = (value: number): number => expect.closeTo(value, 3);
    expect(sticker).toMatchObject({ x: near(540), y: near(960), width: near(388.8), height: near(388.8), turn: near(0), frames: "/shots/cat.frames" });
    expect(phone.addFrame.mock.calls.map(([frame]) => frame.ms)).toEqual([120, 120]);
    await vi.waitFor(() => expect(phone.discard).toHaveBeenCalledWith({ path: "/shots/cat.frames" }));
  });

  it("should try again finer less when the phone made it too large, and say so when it never fits", async () => {
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    phone.render.mockResolvedValueOnce({ path: "/shots/big.mp4", size: 200 * MB, mimeType: "video/mp4" });
    await shoot({ files: [film()] });
    await press("Send");
    const bits = phone.render.mock.calls.map(([one]) => one.videoBits);
    expect(bits).toHaveLength(2);
    expect(phone.discard).toHaveBeenCalledWith({ path: "/shots/big.mp4" });
    expect(sentFiles()).toEqual([["video-1.mp4"]]);
    cleanup();
    phone.probe.mockResolvedValue({ ...facts, durationMs: 5 * 3_600_000, isPlain: false });
    await shoot({ files: [film()] });
    await press("Send");
    expect(phone.render).toHaveBeenCalledTimes(2);
    expect(toasts()).toEqual(["This video is too long for one message. Shorten it."]);
    expect(editor()).toBeInTheDocument();
  });

  it("should show how far it is, stop when asked, and keep everything", async () => {
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    let refuse!: (why: unknown) => void;
    phone.render.mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
    phone.cancel.mockImplementation(async () => refuse({ code: "cancelled" }));
    await shoot({ files: [film()] });
    await press("Without sound");
    await press("Send");
    await act(async () => phone.progress!({ part: 0.42 }));
    const busy = screen.getByRole("progressbar", { name: "Preparing the video" });
    expect(busy).toHaveAttribute("aria-valuenow", "42");
    fireEvent.click(within(busy).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(toasts()).toEqual([]);
    expect(button("Without sound")).toHaveAttribute("aria-pressed", "true");
    expect(phone.discard).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("should keep the edits and say why when the phone cannot write it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    phone.render.mockRejectedValue({ code: "storage" });
    await shoot({ files: [film()] });
    await press("Send");
    expect(toasts()).toEqual(["There is no room left on the phone"]);
    expect(editor()).toBeInTheDocument();
  });

  it("should say that it was the video when the phone cannot make it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    phone.render.mockRejectedValueOnce({ code: "failed" });
    await shoot({ files: [film()] });
    await press("Send");
    expect(toasts()).toEqual(["The video could not be prepared. Please try again."]);
  });

  it("should take it off the phone when it is removed or the editor is left", async () => {
    await shoot({ files: [film({ path: "/shots/1.mp4" }), film({ path: "/shots/2.mp4", from: "row" }), film({ path: "content://3", from: "gallery" })] });
    await press("Remove");
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/1.mp4" }]]);
    await press("Close");
    await act(async () => { useConfirmStore.getState().confirm(); });
    expect(phone.discard.mock.calls.slice(1)).toEqual([[{ path: "/shots/2.mp4" }], [{ path: "content://3" }]]);
  });

  describe("in two conversations at once", () => {
    const other = { channelId: "other", channelName: "random" };
    /** The first is being written, the second waits behind it. */
    async function both() {
      phone.probe.mockResolvedValue({ ...facts, isPlain: false });
      const done: ((made: unknown) => void)[] = [];
      phone.render.mockImplementation(() => new Promise((resolve) => { done.push(resolve); }));
      const sendOther = vi.fn<ChatContextValue["sendMessage"]>().mockResolvedValue(true);
      const { go } = await shoot({ files: [film({ path: "/shots/1.mp4" })] });
      await press("Send");
      await go({ ...other, sendMessage: sendOther });
      openCamera.mockResolvedValueOnce({ files: [film({ path: "/shots/2.mp4", name: "video-2.mp4" })], system: false });
      await press("Attach file");
      await press("Camera");
      await press("Send");
      const finish = async (at: number) => { await act(async () => done[at]({ path: "/shots/made.mp4", size: 4, mimeType: "video/mp4" })); await settle(); };
      return { go, sendOther, finish, rendered: () => phone.render.mock.calls.map(([made]) => made.path) };
    }

    it("should make one after the other, since the phone drops an earlier one for a later", async () => {
      const { sendOther, finish, rendered } = await both();
      expect(rendered()).toEqual(["/shots/1.mp4"]);
      // How far the first is says nothing about the second.
      await act(async () => phone.progress!({ part: 0.5 }));
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
      await finish(0);
      expect(sentFiles()).toEqual([["video-1.mp4"]]);
      expect(rendered()).toEqual(["/shots/1.mp4", "/shots/2.mp4"]);
      await finish(1);
      expect(sendOther.mock.calls.map(([, sent]) => sent?.map((file) => file.name))).toEqual([["video-2.mp4"]]);
    });

    it("should stop only the one whose Cancel is pressed", async () => {
      const { sendOther, finish, rendered } = await both();
      fireEvent.click(within(screen.getByRole("progressbar")).getByRole("button", { name: "Cancel" }));
      await settle();
      expect(phone.cancel).not.toHaveBeenCalled();
      expect(screen.queryByRole("progressbar")).toBeNull();
      await finish(0);
      expect(sentFiles()).toEqual([["video-1.mp4"]]);
      expect(rendered()).toEqual(["/shots/1.mp4"]);
      expect(sendOther).not.toHaveBeenCalled();
    });

    it("should say so when the phone gives one up that nobody stopped", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      phone.probe.mockResolvedValue({ ...facts, isPlain: false });
      phone.render.mockRejectedValue({ code: "cancelled" });
      await shoot({ files: [film()] });
      await press("Send");
      expect(toasts()).toEqual(["The video could not be prepared. Please try again."]);
    });
  });

  it("should look at every video before it goes, also one that was not opened yet", async () => {
    let answer!: (value: unknown) => void;
    phone.probe.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })).mockResolvedValue({ ...facts, isPlain: false });
    await shoot({ files: [film({ path: "/shots/1.mp4" }), film({ path: "/shots/2.mp4", from: "gallery", size: 900 * MB })] });
    fireEvent.click(button("Send"));
    await act(async () => answer({ ...facts, isPlain: false }));
    await settle();
    expect(phone.render.mock.calls.map(([made]) => made.path)).toEqual(["/shots/1.mp4", "/shots/2.mp4"]);
    expect(phone.read).toEqual(["/shots/made.mp4", "/shots/made.mp4"]);
    expect(sentFiles()[0]).toHaveLength(2);
  });

  it("should not begin a video that was stopped while its layers were still being drawn", async () => {
    let drawn!: () => void;
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((done) => { drawn = () => done(new Blob(["png"], { type: "image/png" })); });
    await shoot({ files: [film()] });
    await press("Draw");
    await drag([100, 100], [200, 300]);
    await press("Done");
    await press("Send");
    fireEvent.click(within(screen.getByRole("progressbar", { name: "Preparing the video" })).getByRole("button", { name: "Cancel" }));
    await act(async () => drawn());
    await settle();
    expect(phone.render).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(editor()).toBeInTheDocument();
  });

  it("should keep the cut and the silence of a mirrored video", async () => {
    await shoot({ files: [film()] });
    await press("Without sound");
    await press("Crop and turn");
    await press("Mirror");
    await press("Done");
    expect(button("Without sound")).toHaveAttribute("aria-pressed", "true");
    await press("Send");
    expect(job()).toMatchObject({ sound: false });
  });

  it("should send one the phone cannot open as it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockRejectedValue({ code: "failed" });
    await shoot({ files: [film()] });
    expect(screen.getByText("This video cannot be shown here. It is sent as it is.")).toBeInTheDocument();
    await press("Send");
    expect(sentFiles()).toEqual([["video-1.mp4"]]);
  });

  it("should say which video is too long before it makes any, whichever is on the screen", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockImplementation(async ({ path }: { path: string }) => ({ ...facts, isPlain: false, durationMs: path.includes("long") ? 10 * 3_600_000 : facts.durationMs }));
    await shoot({ files: [film(), { ...film(), path: "/shots/long.mp4", name: "long.mp4" }] });
    const picks = () => screen.getAllByRole("button", { name: /^Video \d/ });
    fireEvent.click(picks()[0]);
    await settle();
    await press("Send");
    expect(phone.render).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["This video is too long for one message. Shorten it."]);
    expect(picks()[1]).toHaveAttribute("aria-pressed", "true");
  });

  it("should show the one that could not be made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockResolvedValue({ ...facts, isPlain: false });
    phone.render.mockRejectedValueOnce({ code: "failed" });
    await shoot({ files: [film(), photo("b.jpg")] });
    fireEvent.click(screen.getByRole("button", { name: /^Photo \d/ }));
    await settle();
    await press("Send");
    expect(screen.getByRole("button", { name: /^Video \d/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("should send one whose size the phone does not know", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockRejectedValue({ code: "failed" });
    await shoot({ files: [{ ...film(), from: "gallery", size: 0 }] });
    await press("Send");
    expect(sentFiles()).toEqual([["video-1.mp4"]]);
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

  it("should keep a sticker that arrives while the photo is being cropped, on its place in the mirror", async () => {
    let arrive!: (picture: unknown) => void;
    stamps.stickerStamp.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    await shoot({ files: [photo("a.jpg")] });
    await press("Emoji and stickers");
    fireEvent.click(screen.getByText("cat"));
    await press("Crop and turn");
    await press("Mirror");
    await act(async () => arrive({ picture: {}, width: 10, height: 10 }));
    await press("Done");
    const { "a.jpg": edit } = await sentEdits();
    expect(edit.look.mirrored).toBe(true);
    expect(edit.items).toHaveLength(1);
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

describe("when the message takes none of the finished files", () => {
  it("should stay open and send nothing", async () => {
    const huge = Object.defineProperty(photo("huge.jpg"), "size", { value: 200 * 1024 * 1024 });
    files.finishPhoto.mockResolvedValueOnce(huge);
    await shoot({ files: [photo("a.jpg")] });
    await press("Send");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(1);
    expect(editor()).toBeInTheDocument();
    expect(button("Send")).toHaveAttribute("aria-busy", "false");
  });
});

describe("the ways into the editor", () => {
  const inputs = () => [...document.querySelectorAll<HTMLInputElement>(".input-box input[type=file]")];
  const choose = async (input: HTMLInputElement, ...chosen: File[]) => {
    fireEvent.change(input, { target: { files: chosen } });
    await settle();
  };

  it("should open what the phone's gallery brings, and send it only from there", async () => {
    picker.supportsNativePicker.mockImplementation((kind) => kind !== "camera");
    picker.pickNative.mockResolvedValueOnce({ media: [photo("a.jpg"), photo("b.jpg")], skipped: [], oversized: [], surplus: [] });
    compose();
    await press("Attach file");
    await press("Gallery");
    expect(editor()).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
    await press("Send");
    expect(sentFiles()).toEqual([["done-a.jpg", "done-b.jpg"]]);
  });

  it("should leave files alone: they go to the message as they are", async () => {
    picker.supportsNativePicker.mockReturnValue(true);
    picker.pickNative.mockResolvedValueOnce({ media: [photo("scan.jpg")], skipped: [], oversized: [], surplus: [] });
    compose();
    await press("Attach file");
    await press("Files");
    expect(editor()).toBeNull();
    expect(picker.pickNative).toHaveBeenLastCalledWith("files", 10, expect.objectContaining({ maxBytes: expect.any(Number) }), false);
    await press("Send");
    expect(sentFiles()).toEqual([["scan.jpg"]]);
  });

  it("should open what a browser's gallery and the phone's own camera app bring", async () => {
    compose();
    const [file, media, camera] = inputs();
    expect(camera).toHaveAttribute("capture");
    for (const input of [media, camera]) {
      await choose(input, photo("a.jpg"));
      expect(editor()).toBeInTheDocument();
      await press("Close");
      await act(async () => { useConfirmStore.getState().confirm(); });
      expect(editor()).toBeNull();
    }
    await choose(file, photo("b.jpg"));
    expect(editor()).toBeNull();
  });

  it("should open the camera from the phone's composer, where the button makes room for the text", async () => {
    useUIStore.setState({ singleConversation: true });
    compose();
    const camera = () => document.querySelector<HTMLButtonElement>(".composer-camera")!;
    expect(camera()).toHaveAttribute("data-hidden", "false");
    openCamera.mockResolvedValueOnce({ files: [photo("a.jpg")], system: false });
    fireEvent.click(camera());
    await settle();
    expect(editor()).toBeInTheDocument();
    fireEvent.change(caption(), { target: { value: "hi" } });
    expect(camera()).toHaveAttribute("data-hidden", "true");
    expect(camera()).toHaveAttribute("inert");
  });
});

describe("when the user goes to another conversation", () => {
  const other = { channelId: "other", channelName: "random" };

  it("should keep the photos and what was done to them, with the way back, for this one alone", async () => {
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    await drag([100, 100], [200, 300]);
    await press("Done");
    await go(other);
    expect(editor()).toBeNull();
    await go();
    expect(editor()).toBeInTheDocument();
    await press("Undo");
    await press("Redo");
    expect((await sentEdits())["a.jpg"].strokes).toHaveLength(1);
    expect(editor()).toBeNull();
  });

  it("should close the camera, and keep what it brings for the conversation that asked", async () => {
    let bring!: (result: ShotResult) => void;
    const view = compose();
    openCamera.mockReturnValueOnce(new Promise((resolve) => { bring = resolve; }));
    await press("Attach file");
    await press("Camera");
    const [request] = openCamera.mock.lastCall!;
    const withdraw = vi.spyOn(useShotCameraStore.getState(), "withdraw");
    view.rerender(conversation(other));
    expect(withdraw).toHaveBeenCalledWith(request);
    await act(async () => bring({ files: [photo("a.jpg")], system: false }));
    expect(editor()).toBeNull();
    view.rerender(conversation());
    await settle();
    expect(editor()).toBeInTheDocument();
  });

  it("should send what was on its way, once, and show how far it is to whoever comes back", async () => {
    let make!: (file: File) => void;
    files.finishPhoto.mockReturnValueOnce(new Promise((resolve) => { make = resolve; }));
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await press("Send");
    await go(other);
    await go();
    expect(button("Send")).toHaveAttribute("aria-busy", "true");
    await act(async () => make(photo("done.jpg")));
    await settle();
    expect(sentFiles()).toEqual([["done.jpg"]]);
    expect(editor()).toBeNull();
  });

  it("should give back the edits, not only the finished files, when the send fails meanwhile", async () => {
    let answer!: (ok: boolean) => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await press("Draw");
    await drag([100, 100], [200, 300]);
    await press("Done");
    await press("Send");
    await go(other);
    await act(async () => answer(false));
    await settle();
    await go();
    await press("Undo");
    expect(button("Redo")).toBeEnabled();
    files.finishPhoto.mockClear();
    expect((await sentEdits())["a.jpg"].strokes).toEqual([]);
  });

  it("should keep what came back while the next ones were made ready, and send those alone", async () => {
    let answer!: (ok: boolean) => void, make!: (file: File) => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await press("Send");
    await go(other);
    await go();
    openCamera.mockResolvedValueOnce({ files: [photo("b.jpg")], system: false });
    await press("Attach file");
    await press("Camera");
    files.finishPhoto.mockReturnValueOnce(new Promise((resolve) => { make = resolve; }));
    await press("Send");
    await act(async () => answer(false));
    await settle();
    await act(async () => make(photo("done-b.jpg")));
    await settle();
    expect(sentFiles()).toEqual([["done-a.jpg"], ["done-b.jpg"]]);
    expect(editor()).toBeInTheDocument();
    expect(Object.keys(await sentEdits())).toContain("a.jpg");
    expect(sentFiles().at(-1)).toEqual(["done-a.jpg"]);
    expect(editor()).toBeNull();
  });

  it("should keep the caption that was written when Send was pressed, and give it back when that is stopped", async () => {
    let make!: (file: File) => void, answer!: (ok: boolean) => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { go } = await shoot({ files: [photo("a.jpg")] });
    fireEvent.change(caption(), { target: { value: "one" } });
    await press("Send");
    await go(other);
    await go();
    openCamera.mockResolvedValueOnce({ files: [photo("b.jpg")], system: false });
    await press("Attach file");
    await press("Camera");
    fireEvent.change(caption(), { target: { value: "two" } });
    files.finishPhoto.mockReturnValueOnce(new Promise((resolve) => { make = resolve; }));
    await press("Send");
    expect(caption().value).toBe("two");
    await act(async () => answer(false));
    await act(async () => make(photo("done-b.jpg")));
    await settle();
    expect(sendMessage.mock.calls.map(([text]) => text)).toEqual(["one", "two"]);
    expect(caption().value).toBe("one");
    vi.spyOn(console, "error").mockImplementation(() => {});
    files.finishPhoto.mockRejectedValueOnce(new Error("broken"));
    await press("Send");
    expect(caption().value).toBe("one");
  });

  it("should keep the photos when the send breaks off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: (why: Error) => void;
    sendMessage.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await press("Send");
    await go(other);
    await act(async () => fail(new Error("no key")));
    await settle();
    await go();
    expect(editor()).toBeInTheDocument();
  });

  it("should forget everything at sign-out", async () => {
    const { go } = await shoot({ files: [photo("a.jpg")] });
    await go(other);
    act(() => resetPhotoSessions());
    await go();
    expect(editor()).toBeNull();
  });
});

describe("while an earlier message is still on its way", () => {
  it("should send the photos after it, without its text and files", async () => {
    let arrive!: (ok: boolean) => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
    picker.supportsNativePicker.mockReturnValue(true);
    picker.pickNative.mockResolvedValueOnce({ media: [photo("scan.jpg")], skipped: [], oversized: [], surplus: [] });
    await shoot({ files: [] });
    await press("Attach file");
    await press("Files");
    fireEvent.change(document.querySelector(".input-box textarea")!, { target: { value: "first" } });
    await press("Send");
    openCamera.mockResolvedValueOnce({ files: [photo("a.jpg")], system: false });
    await press("Attach file");
    await press("Camera");
    await press("Send");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => arrive(true));
    await settle();
    expect(sendMessage.mock.calls.map(([text]) => text)).toEqual(["first", ""]);
    expect(sentFiles()).toEqual([["scan.jpg"], ["done-a.jpg"]]);
  });

  const reply = (id: string) => ({ id, content: id, author: { id: "c1", username: "can", display_name: null } }) as unknown as ChatContextValue["replyingTo"];
  const field = () => document.querySelector<HTMLTextAreaElement>(".input-box textarea")!;
  const removable = () => [...document.querySelectorAll<HTMLButtonElement>(".file-preview-remove")];
  const previews = () => document.querySelectorAll(".file-preview-item").length;

  /** A group on a slow line: nothing is answered before the test says so. */
  function slowly() {
    const answers: ((ok: boolean) => void)[] = [];
    sendMessage.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const group: Partial<ChatContextValue> = { mode: "group", channelId: "g", sendsInBackground: false };
    const view = compose(group);
    return {
      answer: async (at: number, ok: boolean) => { await act(async () => answers[at](ok)); await settle(); },
      show: async (over: Partial<ChatContextValue> = {}) => { view.rerender(conversation({ ...group, ...over })); await settle(); },
      sendPhoto: async (name: string, text = "") => {
        openCamera.mockResolvedValueOnce({ files: [photo(name)], system: false });
        await press("Attach file");
        await press("Camera");
        if (text) fireEvent.change(caption(), { target: { value: text } });
        await press("Send");
      },
    };
  }
  const sentTexts = () => sendMessage.mock.calls.map(([text]) => text);

  it("should send each with its own files and caption, however many wait", async () => {
    const { sendPhoto, answer } = slowly();
    await sendPhoto("1.jpg", "one");
    await sendPhoto("2.jpg", "two");
    await sendPhoto("3.jpg", "three");
    fireEvent.change(field(), { target: { value: "half a sen" } });
    for (const at of [0, 1, 2]) await answer(at, true);
    expect(sentFiles()).toEqual([["done-1.jpg"], ["done-2.jpg"], ["done-3.jpg"]]);
    expect(sentTexts()).toEqual(["one", "two", "three"]);
    expect(field().value).toBe("half a sen");
    expect(previews()).toBe(0);
  });

  it("should answer only the message that was chosen when it was sent", async () => {
    const { sendPhoto, answer, show } = slowly();
    const setReplyingTo = vi.fn();
    await show({ replyingTo: reply("m1"), setReplyingTo });
    await sendPhoto("1.jpg");
    useMobileStore.setState({ drafts: {} });
    await show({ replyingTo: reply("m2") });
    await sendPhoto("2.jpg");
    await show({ replyingTo: null });
    await sendPhoto("3.jpg");
    for (const at of [0, 1, 2]) await answer(at, true);
    expect(sendMessage.mock.calls.map(([, , to]) => to)).toEqual(["m1", "m2", undefined]);
  });

  it("should not send what is taken away while it waits, and give its caption back", async () => {
    const { sendPhoto, answer } = slowly();
    await sendPhoto("1.jpg");
    await sendPhoto("2.jpg", "two");
    await sendPhoto("3.jpg", "three");
    // The one on its way is stopped by the bar instead.
    expect([previews(), removable().length]).toEqual([3, 2]);
    fireEvent.click(removable()[0]);
    await settle();
    expect(field().value).toBe("two");
    await answer(0, true);
    await answer(1, true);
    expect(sentFiles()).toEqual([["done-1.jpg"], ["done-3.jpg"]]);
    expect(sentTexts()).toEqual(["", "three"]);
  });

  it("should give back what did not go, before what was written since, and send the others", async () => {
    const { sendPhoto, answer } = slowly();
    await sendPhoto("1.jpg", "one");
    await sendPhoto("2.jpg", "two");
    fireEvent.change(field(), { target: { value: "later" } });
    await answer(0, false);
    expect(field().value).toBe("one\nlater");
    expect(previews()).toBe(2);
    await answer(1, true);
    expect(sentFiles()).toEqual([["done-1.jpg"], ["done-2.jpg"]]);
    expect([previews(), removable().length]).toEqual([1, 1]);
  });

  it("should go on in one line when the user leaves and comes back, and still let them take one away", async () => {
    const { sendPhoto, answer, show } = slowly();
    await sendPhoto("1.jpg");
    await sendPhoto("2.jpg");
    await show({ channelId: "other" });
    expect(previews()).toBe(0);
    await show();
    expect([previews(), removable().length]).toEqual([2, 1]);
    await sendPhoto("3.jpg");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    fireEvent.click(removable()[0]);
    await answer(0, false);
    expect(editor()).toBeNull();
    await answer(1, true);
    expect(sentFiles()).toEqual([["done-1.jpg"], ["done-3.jpg"]]);
    expect(previews()).toBe(1);
  });

  it("should give back several in the order they were sent, before what was written since", async () => {
    const { answer, sendPhoto } = slowly();
    const type = (value: string) => fireEvent.change(field(), { target: { value } });
    type("one");
    await press("Send");
    await sendPhoto("2.jpg", "two");
    await sendPhoto("3.jpg", "three");
    type("later");
    for (const at of [0, 1, 2]) await answer(at, false);
    expect(field().value).toBe("one\ntwo\nthree\nlater");
    await press("Send");
    expect(sentFiles().at(-1)).toEqual(["done-2.jpg", "done-3.jpg"]);
  });

  it("should keep that order in the draft and the editor when the conversation is closed", async () => {
    const { answer, sendPhoto, show } = slowly();
    await sendPhoto("1.jpg", "one");
    await sendPhoto("2.jpg", "two");
    await sendPhoto("3.jpg", "three");
    await show({ channelId: "other" });
    for (const at of [0, 1, 2]) await answer(at, false);
    await show();
    expect(caption().value).toBe("one\ntwo\nthree");
    files.finishPhoto.mockClear();
    await press("Send");
    expect(files.finishPhoto.mock.calls.map(([file]) => file.name)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
  });

  /** What the server knows a repeated message by. */
  const nonces = () => sendMessage.mock.calls.map((call) => call[4]);

  it("should send again what may have arrived under the same number, whatever went in between", async () => {
    const { sendPhoto, answer } = slowly();
    fireEvent.change(field(), { target: { value: "one" } });
    await press("Send");
    await sendPhoto("2.jpg", "two");
    await answer(0, false);
    await answer(1, true);
    expect(field().value).toBe("one");
    await press("Send");
    const [first, second, again] = nonces();
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
    expect(again).toBe(first);
  });

  it("should count what was changed, or written anew, as another message", async () => {
    const { answer } = slowly();
    const type = (value: string) => fireEvent.change(field(), { target: { value } });
    type("one");
    await press("Send");
    await answer(0, false);
    type("one more");
    await press("Send");
    await answer(1, false);
    type("");
    type("one more");
    await press("Send");
    expect(new Set(nonces()).size).toBe(3);
  });

  it("should not take the same words for the message that failed once something else was made of that", async () => {
    const { answer } = slowly();
    const type = (value: string) => fireEvent.change(field(), { target: { value } });
    type("ok");
    await press("Send");
    await answer(0, false);
    type("ok, coming");
    await press("Send");
    await answer(1, true);
    type("ok");
    await press("Send");
    expect(sentTexts()).toEqual(["ok", "ok, coming", "ok"]);
    expect(new Set(nonces()).size).toBe(3);
  });

  it("should send the editor's photos alone when so many files came back that both do not fit", async () => {
    const { answer, sendPhoto, show } = slowly();
    openCamera.mockResolvedValueOnce({ files: Array.from({ length: 10 }, (_, i) => photo(`${i}.jpg`)), system: false });
    await press("Attach file");
    await press("Camera");
    await press("Send");
    picker.supportsNativePicker.mockReturnValue(true);
    picker.pickNative.mockResolvedValueOnce({ media: Array.from({ length: 9 }, (_, i) => photo(`${i}.pdf`)), skipped: [], oversized: [], surplus: [] });
    await press("Attach file");
    await press("Files");
    await press("Send");
    openCamera.mockResolvedValueOnce({ files: [photo("a.jpg"), photo("b.jpg")], system: false });
    await press("Attach file");
    await press("Camera");
    await answer(0, true);
    await answer(1, false);
    files.finishPhoto.mockClear();
    await press("Send");
    expect(sentFiles().at(-1)).toEqual(["done-a.jpg", "done-b.jpg"]);
    expect(toasts()).toEqual([]);
    expect(editor()).toBeNull();
    expect(removable()).toHaveLength(9);
    // Those that fit go together, as before.
    await answer(2, true);
    await sendPhoto("c.jpg");
    expect(sentFiles().at(-1)).toHaveLength(10);
    await show();
  });

  it("should know photos again that came back to the editor, until something is done to them", async () => {
    const { sendPhoto, answer, show } = slowly();
    await sendPhoto("1.jpg", "one");
    await show({ channelId: "other" });
    await answer(0, false);
    await show();
    await press("Send");
    expect(nonces()[1]).toBe(nonces()[0]);
    await show({ channelId: "other" });
    await answer(1, false);
    await show();
    await press("Draw");
    await drag([100, 100], [200, 300]);
    await press("Done");
    await press("Send");
    expect(sentTexts()).toEqual(["one", "one", "one"]);
    expect(nonces()[2]).not.toBe(nonces()[0]);
  });

  it("should take the phone's copies away of what is left behind in the field, but not of what still waits to go", async () => {
    const { show, sendPhoto } = slowly();
    picker.supportsNativePicker.mockReturnValue(true);
    const pick = async (name: string) => {
      picker.pickNative.mockResolvedValueOnce({ media: [photo(name)], skipped: [], oversized: [], surplus: [] });
      await press("Attach file");
      await press("Files");
    };
    await sendPhoto("1.jpg");
    await pick("sent.mov");
    await press("Send");
    await pick("left.mov");
    await show({ channelId: "other" });
    expect(picker.releaseNativeFile.mock.calls.map(([one]) => one.name)).toEqual(["left.mov"]);
  });

  it("should send a text written meanwhile after them, with one press", async () => {
    const { sendPhoto, answer } = slowly();
    await sendPhoto("1.jpg");
    fireEvent.change(field(), { target: { value: "next" } });
    await press("Send");
    expect(field().value).toBe("");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await answer(0, true);
    expect(sentTexts()).toEqual(["", "next"]);
    expect(sentFiles()).toEqual([["done-1.jpg"], []]);
  });
});
