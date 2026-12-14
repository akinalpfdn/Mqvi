import { Capacitor } from "@capacitor/core";
import * as downloads from "../../native/attachmentDownload";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useBlockStore } from "../../stores/blockStore";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { handleBack } from "../../utils/backStack";
import type { ChatMessage } from "../../hooks/useChatContext";
import * as crypto from "../../crypto/fileEncryption";
import MessageAttachments from "../chat/MessageAttachments";
import MediaStage from "./MediaStage";
import MediaGallery from "./MediaGallery";
import { OpenMedia } from "./mediaContext";
import FileViewerOverlay from "./FileViewerOverlay";

const touch = vi.hoisted(() => ({ current: false }));
vi.mock("../../hooks/useMediaQuery", () => ({ useIsTouch: () => touch.current }));

const file = (id: string, mime = "image/jpeg") => ({ id, filename: id, mime_type: mime,
  file_url: "/" + id, thumb_url: "/thumb-" + id, file_size: 5 });
function row(id: string, ...files: ReturnType<typeof file>[]): ChatMessage {
  return { id, user_id: "peer", attachments: files, author: { id: "peer" }, content: null } as ChatMessage;
}
const first = row("a", file("one.jpg"), file("x.txt", "text/plain"), file("two.mp4", "video/mp4"));
const second = row("b", file("three.jpg"));
const jump = vi.fn();

function Source({ message }: { message: ChatMessage }) {
  const open = useContext(OpenMedia);
  return <MessageAttachments message={message} phone={false} stamp={null} openMedia={open} />;
}
function View({ rows = [first, second] }: { rows?: ChatMessage[] }) {
  return <MemoryRouter>
    <MediaGallery mode="channel" messages={rows} channelId="c" onJump={jump}>
      {rows.map((message) => <Source key={message.id} message={message} />)}
    </MediaGallery>
    <FileViewerOverlay />
  </MemoryRouter>;
}
function swipe(dx: number, dy = 0, pinch = false) {
  const stage = document.querySelector(".viewer-stage")!;
  fireEvent.pointerDown(stage, { pointerId: 1, clientX: 180, clientY: 150, button: 0 });
  if (pinch) fireEvent.pointerDown(stage, { pointerId: 2, clientX: 20, clientY: 50, button: 0 });
  fireEvent.pointerMove(stage, { pointerId: 1, clientX: 180 + dx, clientY: 150 + dy });
  if (pinch) fireEvent.pointerUp(stage, { pointerId: 2 });
  fireEvent.pointerUp(stage, { pointerId: 1, clientX: 180 + dx, clientY: 150 + dy });
}

beforeEach(() => {
  touch.current = false;
  jump.mockClear();
  useBlockStore.setState({ blockedUserIds: [], hasLoaded: true });
  useFileViewerStore.getState().close();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens from a chat video, pauses it on selection, skips documents and jumps to the selected message", () => {
  render(<View />);
  fireEvent.click(screen.getByLabelText("two.mp4"));
  const player = document.querySelector<HTMLVideoElement>("video.file-viewer-video")!;
  Object.defineProperty(player, "paused", { value: false });
  const pause = vi.spyOn(player, "pause").mockImplementation(() => {});
  expect(screen.getByRole("dialog")).toHaveAccessibleName("two.mp4");
  const strip = within(screen.getByRole("group", { name: "Media previews" }));
  expect(strip.getAllByRole("button")).toHaveLength(3);
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(pause).toHaveBeenCalledOnce();
  expect(screen.getByRole("dialog")).toHaveAccessibleName("one.jpg");
  expect(screen.getByLabelText("Previous media")).toBeDisabled();
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(screen.getByRole("dialog")).toHaveAccessibleName("one.jpg");
  fireEvent.click(screen.getByLabelText("Next media"));
  expect(screen.getByRole("dialog")).toHaveAccessibleName("two.mp4");
  fireEvent.click(strip.getByRole("button", { name: /three.jpg/ }));
  expect(strip.getByRole("button", { name: /three.jpg/ })).toHaveAttribute("aria-current", "true");
  expect(screen.getByLabelText("Next media")).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Go to message"));
  expect(jump).toHaveBeenCalledWith("b");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not hijack a pinch, a short drag or the first edge, and dismisses after a downward drag", async () => {
  touch.current = true;
  render(<View />);
  fireEvent.click(screen.getByLabelText("one.jpg"));
  swipe(-140, 0, true);
  swipe(-15);
  swipe(150);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("one.jpg");
  swipe(-140);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("two.mp4");
  swipe(140);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("one.jpg");
  swipe(0, 150);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(jump).not.toHaveBeenCalled();
});

it("follows attachment identity through inserts and closes on removal or blocking", () => {
  const { rerender } = render(<View />);
  fireEvent.click(screen.getByLabelText("three.jpg"));
  rerender(<View rows={[row("older", file("older.jpg")), first, second]} />);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("three.jpg");
  rerender(<View rows={[first]} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByLabelText("one.jpg"));
  act(() => useBlockStore.setState({ blockedUserIds: ["peer"] }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps individual documents outside the gallery", () => {
  render(<View />);
  fireEvent.click(screen.getByText("x.txt"));
  expect(screen.queryByRole("group", { name: "Media previews" })).toBeNull();
  expect(screen.getByRole("dialog")).toHaveAccessibleName("x.txt");
  act(() => { handleBack(); });
  expect(useFileViewerStore.getState().item).toBeNull();
});

it("aborts stale encrypted opens and revokes the selected object URL when moving away", async () => {
  const secret = row("enc", file("sealed", "application/octet-stream"));
  secret.encryption_version = 1;
  secret.e2ee_file_keys = [{ key: "k", iv: "i", filename: "private.mp4", mimeType: "video/mp4", originalSize: 4, digest: "" }];
  const plain = new File(["demo"], "private.mp4", { type: "video/mp4" });
  let finish!: (f: File) => void;
  const decrypt = vi.spyOn(crypto, "decryptFile")
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue(plain);
  const create = vi.fn(() => "blob:preview");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  render(<View rows={[first, secret]} />);
  fireEvent.click(screen.getByLabelText("two.mp4"));
  expect(decrypt).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: "ArrowRight" });
  expect(screen.getByRole("status")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(decrypt.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => finish(plain));
  expect(create).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(document, { key: "ArrowRight" }); });
  expect(document.querySelector(".file-viewer-video")).toHaveAttribute("src", "blob:preview");
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(revoke).toHaveBeenCalledWith("blob:preview");
});

it("leaves a zoomed image to the pan handler even on long horizontal and vertical drags", () => {
  const close = vi.fn();
  const select = vi.fn();
  const entries = first.attachments.map((attachment) => ({
    attachment, name: attachment.filename, mime: "image/jpeg", messageId: first.id,
  }));
  render(<MediaStage touch close={close} zoom={{ current: { state: { scale: 2 } } }}
    gallery={{ entries, index: 1, select, jump, error: false, retry: vi.fn() }}>
    <span>Zoomed</span>
  </MediaStage>);
  swipe(-180);
  swipe(0, 180);
  expect(select).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLElement>(".viewer-plane")?.style.transform).toBe("");
});

it("offers retry on failed decryption and never uses the encrypted file URL as a playable source", async () => {
  const secret = row("enc", file("sealed", "application/octet-stream"));
  secret.encryption_version = 1;
  secret.e2ee_file_keys = [{ key: "k", iv: "i", filename: "private.mp4", mimeType: "video/mp4", originalSize: 4, digest: "" }];
  const decrypt = vi.spyOn(crypto, "decryptFile").mockRejectedValue(new Error("offline"));
  render(<View rows={[first, secret]} />);
  fireEvent.click(screen.getByLabelText("two.mp4"));
  fireEvent.keyDown(document, { key: "ArrowRight" });
  await screen.findByRole("alert");
  expect(document.querySelector(".file-viewer-video")).toBeNull();
  expect(screen.queryByLabelText("Download")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Retry|Try again/ })); });
  expect(decrypt).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(screen.getByRole("dialog")).toHaveAccessibleName("two.mp4");
});

function mockClipboard() {
  vi.stubGlobal("ClipboardItem", class {
    readonly data: Record<string, Promise<Blob>>;
    constructor(data: Record<string, Promise<Blob>>) { this.data = data; }
  });
  const write = vi.fn(async ([item]: { data: Record<string, Promise<Blob>> }[]) => {
    await item.data["image/png"];
  });
  vi.stubGlobal("navigator", { clipboard: { write } });
  return write;
}

it("starts a single clipboard write on tap, reuses PNG bytes and releases the copy button", async () => {
  touch.current = true;
  render(<View rows={[row("a", file("screen.png", "image/png"))]} />);
  fireEvent.click(screen.getByLabelText("screen.png"));
  const write = mockClipboard();
  const png = new Blob(["original"], { type: "image/png" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, blob: async () => png }));
  const button = screen.getByLabelText("Copy");
  fireEvent.click(button);
  fireEvent.click(button);
  expect(write).toHaveBeenCalledOnce();
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  await act(async () => {
    await expect(write.mock.calls[0][0][0].data["image/png"]).resolves.toBe(png);
  });
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute("aria-busy", "false");
});

it("uses the decoded image at original dimensions and allows retry after clipboard denial", async () => {
  touch.current = true;
  render(<View />);
  fireEvent.click(screen.getByLabelText("one.jpg"));
  const write = mockClipboard();
  write.mockRejectedValueOnce(new Error("denied"));
  const image = document.querySelector(".file-viewer-image");
  Object.defineProperties(image, {
    complete: { value: true }, naturalWidth: { value: 1200 }, naturalHeight: { value: 900 },
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    Object.assign(Object.create(null), { drawImage }),
  );
  const sizes: number[][] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    sizes.push([this.width, this.height]);
    callback(new Blob(["encoded"], { type: "image/png" }));
  });
  vi.stubGlobal("fetch", vi.fn());
  const button = screen.getByLabelText("Copy");
  await act(async () => { fireEvent.click(button); });
  expect(button).toBeEnabled();
  await act(async () => { fireEvent.click(button); });
  expect(write).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
  expect(drawImage).toHaveBeenCalledWith(image, 0, 0);
  expect(sizes).toEqual([[1200, 900], [1200, 900]]);
  expect(button).toBeEnabled();
});

it("saves the selected mobile video once without a browser link and restores the button on failure", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const save = vi.spyOn(downloads, "downloadAttachment").mockRejectedValue(new Error("no space"));
  render(<View />);
  fireEvent.click(screen.getByLabelText("two.mp4"));
  const download = screen.getByRole("button", { name: "Download" });
  expect(download).not.toHaveAttribute("href");
  fireEvent.click(download);
  fireEvent.click(download);
  expect(download).toBeDisabled();
  await act(async () => {});
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(expect.stringMatching(/\/two.mp4$/), "two.mp4", "video/mp4", expect.any(AbortSignal));
  expect(download).toBeEnabled();
});

it("keeps the desktop download link and original filename", () => {
  render(<View />);
  fireEvent.click(screen.getByLabelText("one.jpg"));
  const link = screen.getByRole("link", { name: "Download" });
  expect(link).toHaveAttribute("download", "one.jpg");
  expect(link.getAttribute("href")).toMatch(/\/one.jpg$/);
});

it("routes both mobile document fallback actions through the same saver", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const save = vi.spyOn(downloads, "downloadAttachment").mockResolvedValue("cancelled");
  render(<MemoryRouter><FileViewerOverlay /></MemoryRouter>);
  act(() => useFileViewerStore.getState().open({ src: "blob:document", filename: "test.bin", mime: "", size: 4 }));
  const buttons = screen.getAllByRole("button", { name: "Download" });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[1]);
  expect(buttons[0]).toBeDisabled();
  await act(async () => {});
  expect(save).toHaveBeenCalledWith("blob:document", "test.bin", "", expect.any(AbortSignal));
  expect(buttons[1]).toBeEnabled();
});

it("shares a legacy encrypted image until both the gallery and the row release it", async () => {
  const secret = row("enc", file("sealed", "application/octet-stream"));
  secret.encryption_version = 1;
  secret.e2ee_file_keys = [{ key: "k", iv: "i", filename: "secret.png", mimeType: "image/png", originalSize: 4, digest: "" }];
  const decrypt = vi.spyOn(crypto, "decryptFile").mockResolvedValue(new File(["demo"], "secret.png"));
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:shared";
    static revokeObjectURL = revoke;
  });
  const view = render(<View rows={[secret]} />);
  fireEvent.click(await screen.findByAltText("secret.png"));
  await screen.findByRole("dialog");
  expect(decrypt).toHaveBeenCalledOnce();
  act(() => useFileViewerStore.getState().close());
  expect(revoke).not.toHaveBeenCalled();
  view.unmount();
  expect(revoke).toHaveBeenCalledWith("blob:shared");
});

it("refuses to open media while block visibility is unknown", () => {
  useBlockStore.setState({ hasLoaded: false });
  render(<View />);
  fireEvent.click(screen.getByLabelText("two.mp4"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
