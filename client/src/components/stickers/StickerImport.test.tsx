/** Bringing in many stickers: finding them, marking, adding, and what is left when something stops it. */
import { setImmediate } from "node:timers";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { resetStickers, useStickerStore } from "../../stores/stickerStore";
import type { StickerLibrary } from "../../types";
import StickersModal from "./StickersModal";
import { SAVED } from "./stickerPlaces";
import { TOO_FAST_WAIT_MS } from "./useStickerImport";

const finder = vi.hoisted(() => ({
  canFindStickers: vi.fn(), isFolderAllowed: vi.fn(), chooseFolder: vi.fn(), findStickers: vi.fn(),
  stopFinding: vi.fn(), forgetFolder: vi.fn(), pictureSrc: (uri: string) => `local:${uri}`, readFound: vi.fn(),
}));
vi.mock("../../native/stickerFinder", () => finder);
const storage = vi.hoisted(() => ({ getStorageUsage: vi.fn() }));
vi.mock("../../api/profile", () => storage);
const pictures = vi.hoisted(() => ({ readPicture: vi.fn(), encodeSticker: vi.fn() }));
vi.mock("../../utils/stickerImage", () => pictures);

const upload = vi.fn<(picture: Blob, packId: string | null) => Promise<string | null>>();
const onClose = vi.fn();
/** The real one answers from another thread, after however long that takes on a busy machine. */
const digest = async (_: AlgorithmIdentifier, data: BufferSource) => new Uint8Array(data as ArrayBuffer).buffer;
const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  (byte) => byte.toString(16).padStart(2, "0")).join("");
let library: StickerLibrary;
const cells = () => within(screen.getByRole("group", { name: "Stickers" })).getAllByRole<HTMLButtonElement>("button");
const pressed = () => cells().filter((cell) => cell.getAttribute("aria-pressed") === "true").length;
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(() => r())); });
const addButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });

async function open(place = SAVED) {
  render(<StickersModal place={place} onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: /Find stickers|Add many/ }));
  await settle();
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.resetAllMocks();
  vi.spyOn(crypto.subtle, "digest").mockImplementation(digest);
  library = {
    revision: 1,
    stickers: [{ id: "a", file_url: "/f/a", width: 1, height: 1, animated: false, sha256: await hash("kept") }],
    packs: [{ id: "p1", name: "Cats", sticker_ids: [] }],
    recent: [], limits: { max_edge: 512, min_edge: 16, max_bytes: 1000, max_animated_bytes: 2000, max_duration_ms: 1, max_packs: 20, max_per_user: 500 },
  };
  useStickerStore.setState({ available: true, library, upload, load: () => {} });
  finder.canFindStickers.mockReturnValue(true);
  finder.isFolderAllowed.mockResolvedValue(true);
  finder.findStickers.mockResolvedValue(["one", "two", "kept", "bad"].map((uri) => ({ uri, size: 10 })));
  finder.readFound.mockImplementation(async (uri: string) => new Blob([uri]));
  finder.stopFinding.mockResolvedValue(undefined);
  finder.forgetFolder.mockResolvedValue(undefined);
  storage.getStorageUsage.mockResolvedValue({ success: true, data: { bytes_used: 0, quota_bytes: 1_000_000 } });
  pictures.readPicture.mockImplementation(async (blob: Blob) => await blob.text() === "bad" ? { refused: "stickerTooLong" } : { moving: blob });
  upload.mockResolvedValue(null);
  URL.createObjectURL = vi.fn(() => "blob:own");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); resetStickers(); vi.useRealTimers(); });

describe("finding them on the phone", () => {
  it("should say what the system will ask before it does, then search what was chosen", async () => {
    finder.isFolderAllowed.mockResolvedValue(false);
    finder.chooseFolder.mockResolvedValueOnce("cancelled").mockResolvedValueOnce(null);
    await open();
    expect(screen.getAllByRole("listitem").map((step) => step.textContent)).toEqual([expect.stringContaining("Use this folder"), expect.stringContaining("Allow")]);
    expect(finder.findStickers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await settle();
    expect(finder.findStickers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await settle();
    expect(cells()).toHaveLength(4);
  });

  it("should ask for the folder again when it was taken back, and offer another try when the search failed", async () => {
    finder.findStickers.mockResolvedValueOnce("denied");
    await open();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    cleanup();
    finder.findStickers.mockResolvedValueOnce("failed");
    await open();
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(cells()).toHaveLength(4);
  });

  it("should give the folder back when asked, and stop looking when it is left", async () => {
    await open();
    fireEvent.click(cells()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Forget this folder" }));
    await settle();
    expect(finder.forgetFolder).toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Stickers" })).toBeNull();
    expect(screen.queryByText(/marked/)).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(finder.stopFinding).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("1 of 500 stickers")).toBeTruthy();
  });

  it("should not be there off Android, where the same screen takes files, dropped ones too", async () => {
    finder.canFindStickers.mockReturnValue(false);
    await open();
    expect(finder.isFolderAllowed).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    const files = ["x", "y"].map((name) => new File([name], name));
    fireEvent.change(document.querySelector(".sticker-import input[type=file]")!, { target: { files } });
    await act(async () => {
      fireEvent.drop(document.querySelector(".sticker-editor")!, { dataTransfer: { files: [new File(["z"], "z")], types: ["Files"] } });
    });
    await settle();
    expect(pressed()).toBe(3);
    fireEvent.click(addButton());
    await settle();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls.every(([, pack]) => pack === null)).toBe(true);
  });
});

describe("marking and adding", () => {
  it("should mark nothing by itself, and not offer what is kept or cannot be a sticker", async () => {
    await open();
    expect(pressed()).toBe(0);
    expect(cells().map((cell) => cell.disabled)).toEqual([false, false, true, true]);
    expect(cells()[2].title).toBe("You already have this one");
    expect(cells()[3].title).toContain("too long");
    expect(upload).not.toHaveBeenCalled();
  });

  it("should add only what is marked, and say what came of it", async () => {
    await open();
    fireEvent.click(cells()[0]);
    fireEvent.click(cells()[1]);
    fireEvent.click(cells()[1]);
    fireEvent.click(addButton());
    await settle();
    expect(await Promise.all(upload.mock.calls.map(([blob]) => blob.text()))).toEqual(["one"]);
    expect(screen.getByText("1 sticker was added.")).toBeTruthy();
    expect(cells()[0].dataset.state).toBe("kept");
    expect(pressed()).toBe(0);
  });

  it("should mark the newest that fit at once, and pass over what turns out to be saved already", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    try {
      library.limits.max_per_user = 4;
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Mark all" }));
      expect(pressed()).toBe(3);
      fireEvent.click(addButton());
      await settle();
      // The newest goes last: what is saved last is on top.
      expect(await Promise.all(upload.mock.calls.map(([blob]) => blob.text()))).toEqual(["two", "one"]);
      expect(screen.getByText("You already had 1 of them.")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("should scale a still one down and leave a moving one as it is", async () => {
    const small = new Blob(["small"]);
    pictures.readPicture.mockImplementation(async (blob: Blob) => ({ still: blob, width: 900, height: 900, fits: false }));
    pictures.encodeSticker.mockResolvedValue(small);
    await open();
    fireEvent.click(cells()[0]);
    fireEvent.click(addButton());
    await settle();
    expect(upload).toHaveBeenCalledWith(small, null);
  });

  it("should tell of the lack of room before anything is sent", async () => {
    library.limits.max_per_user = 2;
    await open();
    fireEvent.click(cells()[0]);
    expect(addButton().disabled).toBe(false);
    fireEvent.click(cells()[1]);
    expect(screen.getByText("Only 1 more fits. Unmark some.")).toBeTruthy();
    expect(addButton().disabled).toBe(true);
    cleanup();
    library.limits.max_per_user = 500;
    storage.getStorageUsage.mockResolvedValue({ success: true, data: { bytes_used: 995, quota_bytes: 1000 } });
    await open();
    fireEvent.click(cells()[0]);
    expect(screen.getByText("Your storage is full.")).toBeTruthy();
    expect(addButton().disabled).toBe(true);
  });

  it("should put them into a pack as well when it was opened from one, in the order of the grid", async () => {
    await open("p1");
    fireEvent.click(cells()[0]);
    fireEvent.click(cells()[1]);
    fireEvent.click(screen.getByRole("button", { name: "Add to Cats" }));
    await settle();
    expect(await Promise.all(upload.mock.calls.map(async ([blob, pack]) => [await blob.text(), pack]))).toEqual([["one", "p1"], ["two", "p1"]]);
  });
});

describe("when something comes between", () => {
  const many = (n: number) => finder.findStickers.mockResolvedValue(Array.from({ length: n }, (_, i) => ({ uri: `s${i}`, size: 1 })));
  const markAll = () => { for (const cell of cells()) fireEvent.click(cell); };

  it("should keep what a lost connection left out marked, stop asking, and go on from there", async () => {
    many(20);
    await open();
    markAll();
    upload.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue("stickerFailed");
    fireEvent.click(addButton());
    await settle();
    expect(upload.mock.calls.length).toBeLessThan(12);
    expect(screen.getByText("2 stickers were added.")).toBeTruthy();
    expect(pressed()).toBe(18);
    upload.mockClear();
    upload.mockResolvedValue(null);
    fireEvent.click(addButton());
    await settle();
    expect(upload).toHaveBeenCalledTimes(18);
    expect(pressed()).toBe(0);
  });

  it("should take a break when the server asks for one, and lose nothing", async () => {
    many(2);
    await open();
    markAll();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    upload.mockResolvedValueOnce("stickerTooFast").mockResolvedValue(null);
    fireEvent.click(addButton());
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(TOO_FAST_WAIT_MS - 1); });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Taking a short break/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    vi.useRealTimers();
    await settle();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(screen.getByText("2 stickers were added.")).toBeTruthy();
  });

  it("should stop on the user's word, or when no more can be kept, with the rest still marked", async () => {
    many(20);
    await open();
    markAll();
    const answers: ((reason: string | null) => void)[] = [];
    upload.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    fireEvent.click(addButton());
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => { for (const answer of answers) answer(null); });
    await settle();
    expect(upload).toHaveBeenCalledTimes(6);
    expect(pressed()).toBe(14);
    upload.mockReset().mockResolvedValue("stickerLimit");
    fireEvent.click(addButton());
    await settle();
    expect(upload.mock.calls.length).toBeLessThan(8);
    expect(screen.getByText(/the most stickers you can keep/)).toBeTruthy();
  });

  it("should take over a thousand in one go", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    try {
      many(1150);
      library.limits.max_per_user = 2000;
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Mark all" }));
      expect(screen.getByText("1150 marked")).toBeTruthy();
      fireEvent.click(addButton());
      await vi.waitFor(async () => { await settle(); expect(screen.getByText("1150 stickers were added.")).toBeTruthy(); }, { timeout: 20_000 });
      expect(upload).toHaveBeenCalledTimes(1150);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("should make only the first cells of a long list", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    try {
      many(1300);
      await open();
      expect(cells()).toHaveLength(90);
      expect(finder.readFound).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
