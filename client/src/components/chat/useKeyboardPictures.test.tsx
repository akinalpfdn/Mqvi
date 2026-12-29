/** Pictures a phone's keyboard inserts into the message field. */
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { resetStickers, useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import type { Sticker, StickerLibrary } from "../../types";
import { useKeyboardPictures } from "./useKeyboardPictures";

const native = vi.hoisted(() => ({ acceptKeyboardPictures: vi.fn(), onKeyboardPicture: vi.fn() }));
vi.mock("../../native/keyboardPictures", () => native);
const pictures = vi.hoisted(() => ({ isSeeThrough: vi.fn(), readPicture: vi.fn(), encodeSticker: vi.fn() }));
vi.mock("../../utils/stickerImage", () => pictures);

const sticker = { id: "k" } as Sticker;
const uploadToSend = vi.fn<(picture: Blob) => Promise<Sticker | string>>();
const onSticker = vi.fn();
const onFile = vi.fn();
let insert: (file: File | null) => Promise<void>;

function Field({ takesStickers = true, isThere = true }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useKeyboardPictures(field, { onSticker: takesStickers ? onSticker : undefined, onFile });
  return <>{isThere && <textarea ref={field} />}<input aria-label="other" /></>;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.resetAllMocks();
  native.onKeyboardPicture.mockImplementation((listener: (file: File | null) => void) => {
    insert = (file) => act(async () => { listener(file); });
    return () => {};
  });
  useStickerStore.setState({ library: { revision: 1, packs: [], recent: [], limits: {} } as unknown as StickerLibrary, uploadToSend });
  useToastStore.setState({ toasts: [] });
  uploadToSend.mockResolvedValue(sticker);
  pictures.isSeeThrough.mockResolvedValue(true);
});
afterEach(() => { cleanup(); resetStickers(); });

const file = new File(["x"], "keyboard.webp");

it("should send a cut-out at once as a sticker, moving or still", async () => {
  render(<Field />);
  pictures.readPicture.mockResolvedValueOnce({ moving: file });
  await insert(file);
  const small = new Blob(["small"]);
  pictures.readPicture.mockResolvedValueOnce({ still: file, width: 900, height: 900, fits: false });
  pictures.encodeSticker.mockResolvedValue(small);
  await insert(file);
  expect(uploadToSend.mock.calls).toEqual([[file], [small]]);
  expect(onSticker.mock.calls).toEqual([[sticker], [sticker]]);
  expect(onFile).not.toHaveBeenCalled();
});

it("should put a photo, a GIF, and what is no sticker for the server among the files", async () => {
  render(<Field />);
  pictures.isSeeThrough.mockResolvedValueOnce(false);
  pictures.readPicture.mockResolvedValue({ moving: file });
  await insert(file);
  pictures.readPicture.mockResolvedValueOnce({ refused: "stickerTooLarge" });
  await insert(file);
  pictures.isSeeThrough.mockRejectedValueOnce(new Error("cannot decode"));
  await insert(file);
  expect(onFile).toHaveBeenCalledTimes(3);
  expect(uploadToSend).not.toHaveBeenCalled();
});

it("should attach a cut-out where the conversation takes no stickers", async () => {
  render(<Field takesStickers={false} />);
  await insert(file);
  expect(onFile).toHaveBeenCalledWith(file);
});

it("should say so when it cannot be read or is refused, and send nothing", async () => {
  render(<Field />);
  await insert(null);
  pictures.readPicture.mockResolvedValue({ moving: file });
  uploadToSend.mockResolvedValue("stickerRemovedByAdmin");
  await insert(file);
  expect(useToastStore.getState().toasts).toHaveLength(2);
  expect(onSticker).not.toHaveBeenCalled();
  expect(onFile).not.toHaveBeenCalled();
});

it("should let the keyboard offer pictures only while the message field has the focus, also one that came later", () => {
  const { rerender, unmount } = render(<Field isThere={false} />);
  rerender(<Field />);
  const last = () => native.acceptKeyboardPictures.mock.lastCall?.[0];
  fireEvent.focusIn(screen.getByLabelText("other"));
  expect(last()).toBeUndefined();
  const field = document.querySelector("textarea")!;
  fireEvent.focusIn(field);
  expect(last()).toBe(true);
  fireEvent.focusOut(field);
  expect(last()).toBe(false);
  fireEvent.focusIn(field);
  unmount();
  expect(last()).toBe(false);
});
