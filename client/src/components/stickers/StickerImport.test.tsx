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
  fingerprintsOf: vi.fn(), stopFinding: vi.fn(), forgetFolder: vi.fn(), pictureSrc: (uri: string) => `local:${uri}`, readFound: vi.fn(),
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

async function open() {
  render(<StickersModal place={SAVED} onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Find on this phone" }));
  await settle();
}
/** The phone's answer about what it found: the bytes of a file are its name here. */
async function printsOf(from: number, count: number) {
  const found = await finder.findStickers.mock.results.at(-1)!.value as { uri: string }[];
  return Promise.all(found.slice(from, from + count).map(({ uri }) => hash(uri)));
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
  finder.fingerprintsOf.mockImplementation(printsOf);
  localStorage.clear();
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
    expect(cells()).toHaveLength(3);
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
    expect(cells()).toHaveLength(3);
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

  it("should not be there off Android, where many files open the same grid with all of them marked", async () => {
    finder.canFindStickers.mockReturnValue(false);
    render(<StickersModal place={SAVED} onClose={onClose} />);
    expect(screen.queryByRole("button", { name: "Find on this phone" })).toBeNull();
    const files = [...Array.from({ length: 11 }, (_, i) => `x${i}`), "kept"].map((name) => new File([name], name));
    fireEvent.change(document.querySelector(".sticker-editor input[type=file]")!, { target: { files } });
    await settle();
    expect(finder.isFolderAllowed).not.toHaveBeenCalled();
    expect(finder.stopFinding).not.toHaveBeenCalled();
    // What the user chose stays in sight, and says why it is not taken.
    expect(cells()).toHaveLength(12);
    expect(cells()[11].title).toBe("You already have this one");
    expect(pressed()).toBe(11);
    await act(async () => {
      fireEvent.drop(document.querySelector(".sticker-editor")!, { dataTransfer: { files: [new File(["z"], "z")], types: ["Files"] } });
    });
    await settle();
    expect(pressed()).toBe(12);
    fireEvent.click(addButton());
    await settle();
    expect(upload).toHaveBeenCalledTimes(12);
    expect(upload.mock.calls.every(([, pack]) => pack === null)).toBe(true);
    expect(cells()).toHaveLength(13);
  });
});

describe("leaving out what is saved already", () => {
  const uris = () => cells().map((cell) => cell.querySelector("img")?.getAttribute("src"));

  it("should not list it, say how many there are, and show them when asked", async () => {
    await open();
    expect(uris()).toEqual(["local:one", "local:two", "local:bad"]);
    expect(screen.getByText("You already have 1 of them")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await settle();
    expect(uris()).toEqual(["local:one", "local:two", "local:kept", "local:bad"]);
    expect(cells()[2].disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(cells()).toHaveLength(3);
  });

  it("should list it again once it is deleted", async () => {
    await open();
    act(() => useStickerStore.setState({ library: { ...library, stickers: [] } }));
    expect(uris()).toEqual(["local:one", "local:two", "local:kept", "local:bad"]);
  });

  it("should say so when there is nothing new", async () => {
    finder.findStickers.mockResolvedValue([{ uri: "kept", size: 1 }]);
    await open();
    expect(screen.getByText("You already have every sticker on this phone.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Stickers" })).toBeNull();
  });

  it("should show the same picture of two folders once", async () => {
    finder.findStickers.mockResolvedValue(["a/one", "b/one", "two"].map((uri) => ({ uri, size: 1 })));
    finder.fingerprintsOf.mockImplementation(async () => Promise.all(["one", "one", "two"].map(hash)));
    await open();
    expect(uris()).toEqual(["local:a/one", "local:two"]);
  });

  it("should list only what was compared, in the same places, while the phone reads the rest", async () => {
    finder.findStickers.mockResolvedValue(Array.from({ length: 60 }, (_, i) => ({ uri: `s${i}`, size: 1 })));
    let answer!: () => void;
    finder.fingerprintsOf.mockImplementation(async (from: number, count: number) => {
      if (from > 0) await new Promise<void>((resolve) => { answer = resolve; });
      return printsOf(from, count);
    });
    await open();
    expect(cells()).toHaveLength(48);
    expect(screen.getByText(/48 of 60/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark all" })).toBeNull();
    const before = uris();
    answer();
    await settle();
    expect(cells()).toHaveLength(60);
    expect(uris().slice(0, 48)).toEqual(before);
    expect(screen.getByRole("button", { name: "Mark all" })).toBeTruthy();
  });

  it("should know the file of a scaled one the next time, until the sticker is deleted", async () => {
    pictures.readPicture.mockImplementation(async (blob: Blob) => ({ still: blob, width: 900, height: 900, fits: false }));
    pictures.encodeSticker.mockResolvedValue(new Blob(["small"]));
    await open();
    fireEvent.click(cells()[0]);
    fireEvent.click(addButton());
    await settle();
    expect(uris()).toEqual(["local:two", "local:bad"]);
    cleanup();
    const small = { ...library.stickers[0], id: "s", sha256: await hash("small") };
    useStickerStore.setState({ library: { ...library, stickers: [small] } });
    await open();
    expect(uris()).toEqual(["local:two", "local:kept", "local:bad"]);
    act(() => useStickerStore.setState({ library }));
    expect(uris()).toEqual(["local:one", "local:two", "local:bad"]);
  });

  it("should show everything when the phone cannot compare, and ask again when the folder was taken back meanwhile", async () => {
    finder.fingerprintsOf.mockResolvedValueOnce("failed");
    await open();
    expect(cells()).toHaveLength(4);
    fireEvent.click(cells()[2]);
    fireEvent.click(addButton());
    await settle();
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByText("You already had 1 of them.")).toBeTruthy();
    cleanup();
    finder.fingerprintsOf.mockResolvedValueOnce("denied");
    await open();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Stickers" })).toBeNull();
  });
});

describe("marking and adding", () => {
  it("should mark nothing by itself, and not offer what is kept or cannot be a sticker", async () => {
    await open();
    expect(pressed()).toBe(0);
    expect(cells().map((cell) => cell.disabled)).toEqual([false, false, true]);
    expect(cells()[2].title).toContain("too long");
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
    expect(cells().map((cell) => cell.querySelector("img")?.getAttribute("src"))).toEqual(["local:two", "local:bad"]);
    expect(pressed()).toBe(0);
  });

  it("should mark the newest that fit at once, and tell of the ones that cannot be a sticker", async () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    try {
      library.limits.max_per_user = 4;
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Mark all" }));
      expect(pressed()).toBe(3);
      expect(cells()).toHaveLength(3);
      fireEvent.click(addButton());
      await settle();
      // The newest goes last: what is saved last is on top.
      expect(await Promise.all(upload.mock.calls.map(([blob]) => blob.text()))).toEqual(["two", "one"]);
      expect(screen.getByText(/1 picture was not added/)).toBeTruthy();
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
    expect(cells()).toHaveLength(18);
    upload.mockClear();
    upload.mockResolvedValue(null);
    fireEvent.click(addButton());
    await settle();
    expect(upload).toHaveBeenCalledTimes(18);
    expect(screen.queryByRole("group", { name: "Stickers" })).toBeNull();
    expect(screen.getByText("18 stickers were added.")).toBeTruthy();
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
