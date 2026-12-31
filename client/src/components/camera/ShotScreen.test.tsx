/** The app's own camera screen: what a press does, what comes back, and what is in the way. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => {
  const listeners = new Map<string, (event: never) => void>();
  return {
    listeners,
    gallery: {
      open: vi.fn(), place: vi.fn(), show: vi.fn(), drop: vi.fn(), close: vi.fn(),
      addListener: vi.fn(async (name: string, handler: (event: never) => void) => {
        listeners.set(name, handler);
        return { remove: async () => { if (listeners.get(name) === handler) listeners.delete(name); } };
      }),
    },
    plugin: {
      open: vi.fn(), close: vi.fn(), place: vi.fn(), turn: vi.fn(), take: vi.fn(), sound: vi.fn(), record: vi.fn(), stop: vi.fn(),
      setFlash: vi.fn(), setZoom: vi.fn(), focus: vi.fn(), discard: vi.fn(), openSettings: vi.fn(),
      addListener: vi.fn(async (name: string, handler: (event: never) => void) => {
        listeners.set(name, handler);
        return { remove: async () => { if (listeners.get(name) === handler) listeners.delete(name); } };
      }),
    },
  };
});
vi.mock("@capacitor/core", async (load) => ({
  ...await load<typeof import("@capacitor/core")>(),
  registerPlugin: (name: string) => (name === "ShotGallery" ? native.gallery : native.plugin),
}));

const hasShotGallery = vi.hoisted(() => vi.fn(() => false));
vi.mock("../../native/shotGallery", async (load) => ({ ...await load<typeof import("../../native/shotGallery")>(), hasShotGallery }));
const hasVideoEdit = vi.hoisted(() => vi.fn(() => false));
vi.mock("../../native/videoEdit", async (load) => ({ ...await load<typeof import("../../native/videoEdit")>(), hasVideoEdit }));
const pickNative = vi.hoisted(() => vi.fn());
vi.mock("../../utils/nativePicker", async (load) => ({ ...await load<typeof import("../../utils/nativePicker")>(), pickNative }));

import i18n from "../../i18n";
import { useConfirmStore } from "../../stores/confirmStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useShotCameraStore, type ShotRequest, type ShotResult } from "../../stores/shotCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { handleBack } from "../../utils/backStack";
import shotStyles from "./shot.css?raw";
import ShotScreenHost from "./ShotScreen";

const { plugin } = native;
const lens = { state: "ready", front: false, canTurn: true, hasFlash: true, minZoom: 0.5, maxZoom: 8 };
const say = (name: string, event: unknown) => act(async () => { native.listeners.get(name)?.(event as never); });
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const toasts = () => useToastStore.getState().toasts.map((t) => t.message);
const shutter = () => screen.getByRole("button", { name: /Take a photo|Stop recording/ });
const shot = (n: number, over = {}) => ({ path: `/cache/shots/${n}.jpg`, size: 3, width: 9, height: 16, mimeType: "image/jpeg", ...over });

/** The file behind a shot's path. A page Blob: the test runner's own fetch makes another kind. */
const serve = (text: string) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob([text]) })));

let result: ShotResult | undefined;

async function open(maxFiles = 10, over: Partial<ShotRequest> = {}) {
  render(<ShotScreenHost />);
  act(() => { void useShotCameraStore.getState().open({ maxFiles, maxBytes: 1000, ...over }).then((r) => { result = r; }); });
  await settle();
  await say("shotState", lens);
}
async function tap() {
  fireEvent.pointerDown(shutter(), { pointerId: 1, button: 0 });
  fireEvent.pointerUp(shutter(), { pointerId: 1 });
  await settle();
}
async function hold() {
  fireEvent.pointerDown(shutter(), { pointerId: 1, button: 0, clientY: 500 });
  await act(() => vi.advanceTimersByTimeAsync(300));
}
const release = async () => { fireEvent.pointerUp(shutter(), { pointerId: 1 }); await settle(); };

beforeEach(async () => {
  vi.useFakeTimers();
  await i18n.changeLanguage("en");
  native.listeners.clear();
  for (const fn of Object.values(plugin)) if (fn !== plugin.addListener) fn.mockReset().mockResolvedValue(undefined);
  plugin.close.mockResolvedValue({ callCamera: true });
  plugin.sound.mockResolvedValue({ state: "granted", asked: false });
  let n = 0;
  plugin.take.mockImplementation(async () => shot(n++));
  serve("abc");
  URL.createObjectURL = vi.fn(() => "blob:shot");
  URL.revokeObjectURL = vi.fn();
  result = undefined;
  useToastStore.setState({ toasts: [] });
  useP2PCallStore.setState({ activeCall: null, _adoptCandidate: null });
  useVoiceStore.setState({ currentVoiceChannelId: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the gallery", () => {
  const gallery = async () => { fireEvent.click(screen.getByRole("button", { name: "Gallery" })); await settle(); };
  const picked = (...names: string[]) => ({ media: names.map((name) => new File(["x"], name)), skipped: [], oversized: [], surplus: [] });

  it("should go on with what was taken and what was picked", async () => {
    await open(5);
    await tap();
    pickNative.mockResolvedValueOnce(picked("old.jpg"));
    await gallery();
    expect(pickNative).toHaveBeenLastCalledWith("media", 4, expect.objectContaining({ maxBytes: 1000 }), true);
    expect(result?.files.map((f) => f.name.slice(0, 5))).toEqual(["photo", "old.j"]);
  });

  it("should stay open when nothing is picked, and say what could not be brought", async () => {
    await open();
    await tap();
    pickNative.mockResolvedValueOnce({ media: [], skipped: ["cloud.jpg"], oversized: [], surplus: [] });
    await gallery();
    expect(result).toBeUndefined();
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    expect(toasts()).toHaveLength(1);
  });
});

describe("the gallery row", () => {
  const { gallery } = native;
  const row = () => document.querySelector(".shot-gallery");
  const next = () => screen.queryByRole<HTMLButtonElement>("button", { name: /^Next/ });
  const mark = (id: string) => say("galleryPicking", { id });
  const arrive = async (id: string) => {
    await say("galleryPicked", { id, path: `/cache/shots/${id}`, size: 3, name: `${id}.jpg`, mimeType: "image/jpeg" });
    await settle();
  };
  beforeEach(() => {
    hasShotGallery.mockReturnValue(true);
    for (const fn of Object.values(gallery)) if (fn !== gallery.addListener) fn.mockReset().mockResolvedValue(undefined);
    gallery.open.mockResolvedValue({ shown: true, canGrow: true });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 500, 390, 130));
  });
  afterEach(() => { hasShotGallery.mockReturnValue(false); vi.restoreAllMocks(); });

  it("should send marked photos on with the shots, in the order they came", async () => {
    await open(5);
    expect(gallery.open).toHaveBeenCalledWith({ box: { x: 0, y: 500, width: 390, height: 130 }, maxFiles: 5, maxBytes: 100 * 1024 * 1024, photosOnly: false });
    await mark("a");
    await tap();
    // Its file is still on the way.
    expect(next()).toBeDisabled();
    await arrive("a");
    expect(plugin.discard).toHaveBeenCalledWith({ path: "/cache/shots/a" });
    fireEvent.click(next()!);
    await settle();
    expect(result?.files.map((f) => f.name.slice(0, 5))).toEqual(["photo", "a.jpg"]);
    expect(gallery.close).toHaveBeenCalled();
  });

  it("should leave a marked video on the phone, and delete it with its mark", async () => {
    await open();
    for (const id of ["a", "b"]) {
      await mark(id);
      await say("galleryPicked", { id, path: `/cache/shots/${id}`, size: 9e8, name: `${id}.mov`, mimeType: "video/quicktime" });
    }
    await say("galleryUnpicked", { id: "a" });
    expect(plugin.discard.mock.calls).toEqual([[{ path: "/cache/shots/a" }]]);
    fireEvent.click(next()!);
    await settle();
    expect(result?.files).toEqual([{ path: "/cache/shots/b", size: 9e8, name: "b.mov", mimeType: "video/quicktime", from: "row" }]);
    expect(plugin.discard).toHaveBeenCalledTimes(1);
  });

  it("should take a photo out again when its mark goes, also while its file is on the way", async () => {
    await open();
    await mark("a");
    await arrive("a");
    await mark("b");
    await say("galleryUnpicked", { id: "a" });
    await say("galleryUnpicked", { id: "b" });
    await arrive("b");
    expect(next()).toBeNull();
    expect(plugin.discard).toHaveBeenCalledWith({ path: "/cache/shots/b" });
  });

  it("should refuse only what cannot be made smaller, and not blame an encryption that is not there", async () => {
    await open(5);
    for (const [id, mimeType] of [["a", "image/jpeg"], ["b", "image/gif"]]) {
      serve("x".repeat(2000));
      await mark(id);
      await say("galleryPicked", { id, path: `/cache/shots/${id}`, size: 2000, name: id, mimeType });
      await settle();
    }
    expect(gallery.drop.mock.calls).toEqual([[{ id: "b" }]]);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).not.toMatch(/encrypt/i);
    expect(next()).toHaveTextContent("1");
  });

  it("should take the mark away with the photo, and refuse one that has no room", async () => {
    await open(2);
    await tap();
    await act(async () => {
      for (const id of ["a", "b"]) native.listeners.get("galleryPicking")?.({ id } as never);
    });
    expect(gallery.drop.mock.calls).toEqual([[{ id: "b" }]]);
    expect(toasts()).toEqual(["No more files fit here"]);
    await arrive("a");
    expect(shutter()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[1]);
    expect(gallery.drop).toHaveBeenLastCalledWith({ id: "a" });
    expect(shutter()).toHaveAttribute("aria-disabled", "false");
  });

  it("should say what cannot be brought, and take its mark away", async () => {
    await open();
    await mark("a");
    await say("galleryFailed", { id: "a", reason: "size" });
    expect(toasts()).toHaveLength(1);
    expect(gallery.drop).toHaveBeenCalledWith({ id: "a" });
    expect(next()).toBeNull();
  });

  it("should make way for a question, a call that rings and a recording", async () => {
    await open();
    await tap();
    const shown = () => gallery.show.mock.lastCall?.[0].shown;
    expect(shown()).toBe(true);
    await act(async () => { handleBack(); });
    expect(shown()).toBe(false);
    await act(async () => { useConfirmStore.getState().cancel(); });
    expect(shown()).toBe(true);
    await act(async () => { useP2PCallStore.setState({ incomingCall: { id: "c" } as never }); });
    expect(shown()).toBe(false);
    await act(async () => { useP2PCallStore.setState({ incomingCall: null }); });
    await hold();
    expect(shown()).toBe(false);
    await release();
  });

  it("should grow when it is pulled up, and get low again with Back before the screen closes", async () => {
    await open();
    await say("galleryPulled", undefined);
    expect(gallery.place).toHaveBeenLastCalledWith(expect.objectContaining({ large: true }));
    await act(async () => { handleBack(); });
    expect(gallery.place).toHaveBeenLastCalledWith(expect.objectContaining({ large: false }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("should follow the line over it when that is pulled", async () => {
    await open();
    const line = () => screen.getByRole("button", { name: /gallery/ });
    const pull = (from: number, to: number) => {
      fireEvent.touchStart(line(), { touches: [{ clientY: from }] });
      fireEvent.touchMove(line(), { touches: [{ clientY: to }] });
    };
    pull(500, 495);
    expect(line()).toHaveAttribute("aria-expanded", "false");
    pull(500, 470);
    expect(line()).toHaveAttribute("aria-expanded", "true");
    pull(200, 240);
    expect(line()).toHaveAttribute("aria-expanded", "false");
  });

  it("should leave no gap on a phone without it", async () => {
    gallery.open.mockResolvedValue({ shown: false });
    await open();
    expect(row()).toBeNull();
  });

  it("should keep what is here when the system takes it away", async () => {
    await open();
    await mark("a");
    await arrive("a");
    await mark("b");
    await say("galleryGone", undefined);
    expect(row()).toBeNull();
    expect(next()).toBeEnabled();
  });
});

describe("for whoever takes no videos", () => {
  it("should take a photo with a long press as well, and never ask for the microphone", async () => {
    await open(1, { photosOnly: true });
    expect(screen.getByText("Tap for a photo")).toBeInTheDocument();
    await hold();
    await release();
    expect(plugin.take).toHaveBeenCalledTimes(1);
    expect([plugin.sound, plugin.record].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
    expect(screen.getByText("No more files fit here")).toBeInTheDocument();
  });

  it("should offer no videos from the gallery, neither in the row nor behind the button", async () => {
    hasShotGallery.mockReturnValue(true);
    native.gallery.open.mockReset().mockResolvedValue({ shown: true, canGrow: true });
    for (const fn of [native.gallery.close, native.gallery.place, native.gallery.show]) fn.mockReset().mockResolvedValue(undefined);
    await open(3, { photosOnly: true });
    hasShotGallery.mockReturnValue(false);
    expect(native.gallery.open).toHaveBeenLastCalledWith(expect.objectContaining({ photosOnly: true }));
    pickNative.mockResolvedValueOnce({ media: [], skipped: [], oversized: [], surplus: [] });
    fireEvent.click(screen.getByRole("button", { name: "Gallery" }));
    await settle();
    expect(pickNative).toHaveBeenLastCalledWith("images", 3, expect.objectContaining({ maxBytes: 1000 }), true);
  });
});

describe("shooting", () => {
  it("should not select text under a finger that holds the button: iOS knows only the prefixed name", () => {
    const screenRule = /\.shot-screen \{\s*position[^}]*\}/.exec(shotStyles)?.[0];
    expect(screenRule).toMatch(/-webkit-user-select: none/);
  });

  it("should take a photo with a tap, bring it into the page and clear its file off the phone", async () => {
    await open();
    await tap();
    expect(plugin.take).toHaveBeenCalledTimes(1);
    expect(plugin.record).not.toHaveBeenCalled();
    expect(plugin.discard).toHaveBeenCalledWith({ path: "/cache/shots/0.jpg" });
    await tap();
    fireEvent.click(screen.getByRole("button", { name: "Next (2)" }));
    await settle();
    expect(result?.files.map((f) => [(f as File).type, f.size])).toEqual([["image/jpeg", 3], ["image/jpeg", 3]]);
    expect(result?.files[0].name).toMatch(/^photo-\d{8}-\d{6}\.jpg$/);
    expect(result?.system).toBe(false);
    expect(plugin.close).toHaveBeenCalledTimes(1);
  });

  it("should record more than an encrypted message takes where the editor makes it fit", async () => {
    hasVideoEdit.mockReturnValue(true);
    await open(10, { maxBytes: 25 * 1024 * 1024 });
    await hold();
    hasVideoEdit.mockReturnValue(false);
    expect(plugin.record).toHaveBeenCalledWith({ maxBytes: 100 * 1024 * 1024 });
    await release();
  });

  it("should record while the button is held, within the size a message takes", async () => {
    await open();
    await hold();
    expect(plugin.record).toHaveBeenCalledWith({ maxBytes: 1000 });
    await say("shotTime", { ms: 61_000 });
    expect(screen.getByRole("timer")).toHaveTextContent("1:01");
    expect(plugin.stop).not.toHaveBeenCalled();
    await release();
    expect(plugin.stop).toHaveBeenCalledTimes(1);
    expect(plugin.take).not.toHaveBeenCalled();
    await say("shotRecorded", { shot: shot(9, { path: "/cache/shots/9.mp4", mimeType: "video/mp4", durationMs: 61_000 }), ending: "asked" });
    await settle();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.getByRole("listitem").querySelector("video")).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("should keep a video that the size limit ended, and say so", async () => {
    await open();
    await hold();
    await say("shotRecorded", { shot: shot(9, { mimeType: "video/mp4", durationMs: 10 }), ending: "size" });
    await settle();
    await release();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(toasts()).toEqual(["The size limit was reached. The video is kept up to here."]);
    expect(plugin.take).not.toHaveBeenCalled();
  });

  it("should not record when the finger left before the camera was ready to, or for the phone's question", async () => {
    await open();
    let answer!: (value: unknown) => void;
    plugin.sound.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await hold();
    await release();
    await act(async () => answer({ state: "granted", asked: true }));
    expect(plugin.record).not.toHaveBeenCalled();

    plugin.sound.mockResolvedValue({ state: "granted", asked: false });
    let started!: () => void;
    plugin.record.mockReturnValue(new Promise<void>((resolve) => { started = resolve; }));
    await hold();
    await release();
    await act(async () => started());
    expect(plugin.stop).toHaveBeenCalled();
  });

  it("should record without sound when the microphone was refused, and say so once", async () => {
    await open();
    plugin.sound.mockResolvedValue({ state: "blocked", asked: false });
    for (let i = 0; i < 2; i++) {
      await hold();
      await release();
      await say("shotRecorded", { ending: "failed" });
    }
    expect(plugin.record).toHaveBeenCalledTimes(2);
    expect(toasts().filter((m) => m.includes("no sound"))).toHaveLength(1);
  });

  it("should stop taking when the message is full", async () => {
    await open(1);
    await tap();
    expect(shutter()).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("No more files fit here")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(shutter()).toHaveAttribute("aria-disabled", "false");
  });

  it("should not lose a photo quietly when it cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serve("a");
    await open();
    await tap();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(toasts()).toEqual(["The photo could not be taken. Please try again."]);
    expect(plugin.discard).toHaveBeenCalledTimes(1);
  });
});

describe("during a call", () => {
  it("should take photos only, and say why", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: "c" });
    await open();
    expect(screen.getByText("During a call you can only take photos")).toBeInTheDocument();
    await hold();
    await release();
    expect(plugin.sound).not.toHaveBeenCalled();
    expect(plugin.record).not.toHaveBeenCalled();
    await tap();
    expect(plugin.take).toHaveBeenCalledTimes(1);
  });

  it("should end a recording that a call came before: its stop was not heard", async () => {
    let begin!: () => void;
    plugin.record.mockReturnValueOnce(new Promise<void>((resolve) => { begin = resolve; }));
    await open();
    await hold();
    act(() => useVoiceStore.setState({ currentVoiceChannelId: "c" }));
    plugin.stop.mockClear();
    await act(async () => begin());
    expect(plugin.stop).toHaveBeenCalledTimes(1);
  });

  it("should end a recording when a call starts", async () => {
    await open();
    await hold();
    act(() => useVoiceStore.setState({ currentVoiceChannelId: "c" }));
    expect(plugin.stop).toHaveBeenCalledTimes(1);
  });

  it("should say when the call did not get its camera back", async () => {
    plugin.close.mockResolvedValue({ callCamera: false });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(toasts()).toEqual(["Could not change the camera state."]);
  });
});

describe("a photo that is still being taken", () => {
  it("should be waited for by every way out", async () => {
    await open();
    await tap();
    let done!: (made: unknown) => void;
    plugin.take.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    await tap();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Gallery" })).toBeDisabled();
    await act(async () => done(shot(7)));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Next (2)" }));
    await settle();
    expect(result?.files).toHaveLength(2);
  });
});

describe("when whoever asked goes away", () => {
  const withdraw = () => act(async () => { useShotCameraStore.getState().withdraw(useShotCameraStore.getState().request!); });

  it("should close with what was taken", async () => {
    await open();
    await tap();
    await withdraw();
    expect(result?.files).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should finish the photo that is being taken first", async () => {
    await open();
    let done!: (made: unknown) => void;
    plugin.take.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    await tap();
    await withdraw();
    expect(result).toBeUndefined();
    await act(async () => done(shot(1)));
    await settle();
    expect(result?.files).toHaveLength(1);
  });

  it("should end a recording and bring it", async () => {
    await open();
    await hold();
    await withdraw();
    expect(plugin.stop).toHaveBeenCalled();
    expect(result).toBeUndefined();
    await say("shotRecorded", { shot: shot(1, { path: "/cache/shots/1.mp4", mimeType: "video/mp4", durationMs: 900 }), ending: "asked" });
    expect(result?.files).toHaveLength(1);
  });

  it("should leave another one's camera open", async () => {
    await open();
    await act(async () => { useShotCameraStore.getState().withdraw({ maxFiles: 1, maxBytes: 1 }); });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("the button", () => {
  it("should not be stuck when the lift of a long press never comes", async () => {
    await open(3, { photosOnly: true });
    await hold();
    expect(plugin.take).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(shutter(), { pointerId: 2, button: 0, isPrimary: true });
    fireEvent.pointerUp(shutter(), { pointerId: 2 });
    await settle();
    expect(plugin.take).toHaveBeenCalledTimes(2);
  });

  it("should stay reachable for the finger on it while a photo is taken", async () => {
    await open(3, { photosOnly: true });
    plugin.take.mockReturnValueOnce(new Promise(() => {}));
    await hold();
    expect(shutter()).not.toHaveAttribute("disabled");
    expect(shutter()).toHaveAttribute("aria-disabled", "true");
  });
});

describe("leaving", () => {
  it("should ask before what was taken is gone, also for the phone's back", async () => {
    await open();
    await tap();
    act(() => { handleBack(); });
    await settle();
    expect(useConfirmStore.getState().options?.message).toBe("Delete what you took?");
    act(() => useConfirmStore.getState().cancel());
    await settle();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => { handleBack(); });
    await settle();
    act(() => useConfirmStore.getState().confirm());
    await settle();
    expect(result).toEqual({ files: [], system: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should show the page again and free the camera, however it goes", async () => {
    const view = render(<ShotScreenHost />);
    act(() => { void useShotCameraStore.getState().open({ maxFiles: 1, maxBytes: 1 }).then((r) => { result = r; }); });
    await settle();
    expect(document.documentElement).toHaveClass("shot-open");
    view.unmount();
    await settle();
    expect(document.documentElement).not.toHaveClass("shot-open");
    expect(plugin.close).toHaveBeenCalledTimes(1);
    expect(native.listeners.size).toBe(0);
    expect(result).toEqual({ files: [], system: false });
  });
});

describe("when there is no picture", () => {
  it.each([
    ["denied", "Taking photos and videos needs access to the camera.", "Allow"],
    ["failed", "The camera could not be opened.", "Try again"],
  ])("should offer another try after %s", async (code, text, button) => {
    plugin.open.mockRejectedValueOnce(Object.assign(new Error(), { code }));
    render(<ShotScreenHost />);
    act(() => { void useShotCameraStore.getState().open({ maxFiles: 1, maxBytes: 1 }); });
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    fireEvent.click(screen.getByRole("button", { name: button }));
    await settle();
    expect(plugin.open).toHaveBeenCalledTimes(2);
    await say("shotState", lens);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shutter()).toHaveAttribute("aria-disabled", "false");
  });

  it.each(["denied", "blocked"])("should not offer the phone's camera app when access is %s: it is closed to it too", async (code) => {
    plugin.open.mockRejectedValueOnce(Object.assign(new Error(), { code }));
    render(<ShotScreenHost />);
    act(() => { void useShotCameraStore.getState().open({ maxFiles: 1, maxBytes: 1 }); });
    await settle();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use the phone's camera" })).toBeNull();
  });

  it("should lead to the settings when only those help, and to the phone's camera with what was taken", async () => {
    await open();
    await tap();
    await say("shotState", { state: "blocked" });
    expect(screen.getByRole("alert")).toHaveTextContent("Another app is using the camera.");
    await say("shotState", { state: "free" });
    expect(screen.queryByRole("alert")).toBeNull();
    await say("shotState", { state: "failed" });
    fireEvent.click(screen.getByRole("button", { name: "Use the phone's camera" }));
    await settle();
    expect(result?.system).toBe(true);
    expect(result?.files).toHaveLength(1);
  });
});

describe("the picture", () => {
  it("should zoom within what the camera can, with two fingers and by sliding up from the button", async () => {
    await open();
    const picture = document.querySelector(".shot-picture")!;
    const fingers = (gap: number) => ({ touches: [{ clientX: 0, clientY: 0 }, { clientX: gap, clientY: 0 }] });
    fireEvent.touchStart(picture, fingers(100));
    fireEvent.touchMove(picture, fingers(200));
    expect(plugin.setZoom).toHaveBeenLastCalledWith({ ratio: 2 });
    fireEvent.touchMove(picture, fingers(5000));
    expect(plugin.setZoom).toHaveBeenLastCalledWith({ ratio: 8 });
    fireEvent.touchMove(picture, fingers(1));
    expect(plugin.setZoom).toHaveBeenLastCalledWith({ ratio: 0.5 });
    fireEvent.touchEnd(picture, { touches: [] });
    expect(plugin.focus).not.toHaveBeenCalled();
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset the zoom" }));
    expect(plugin.setZoom).toHaveBeenLastCalledWith({ ratio: 1 });

    await hold();
    fireEvent.pointerMove(shutter(), { pointerId: 1, clientY: 100 });
    expect(plugin.setZoom.mock.lastCall?.[0].ratio).toBeCloseTo(8);
  });

  it("should focus where it is tapped, not where it is dragged", async () => {
    await open();
    const picture = document.querySelector(".shot-picture")!;
    fireEvent.touchStart(picture, { touches: [{ clientX: 40, clientY: 50 }] });
    fireEvent.touchMove(picture, { touches: [{ clientX: 90, clientY: 50 }] });
    fireEvent.touchEnd(picture, { touches: [] });
    expect(plugin.focus).not.toHaveBeenCalled();
    fireEvent.touchStart(picture, { touches: [{ clientX: 40, clientY: 50 }] });
    fireEvent.touchEnd(picture, { touches: [] });
    expect(plugin.focus).toHaveBeenCalledWith({ x: 40, y: 50 });
  });

  it("should keep the icons upright on a phone held sideways, and leave a tablet's page to turn itself", async () => {
    await open();
    const turned = () => screen.getByRole("dialog").style.getPropertyValue("--shot-tilt");
    useUIStore.setState({ singleConversation: true });
    // Held clockwise, an icon goes against the clock.
    await say("shotTilt", { degrees: 90 });
    expect(turned()).toBe("-90deg");
    await say("shotTilt", { degrees: 270 });
    expect(turned()).toBe("90deg");
    act(() => useUIStore.setState({ singleConversation: false }));
    expect(turned()).toBe("0deg");
  });

  it("should go through the flash and turn the camera", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Flash off" }));
    fireEvent.click(screen.getByRole("button", { name: "Flash automatic" }));
    expect(plugin.setFlash.mock.calls.map(([o]) => o.mode)).toEqual(["auto", "on"]);
    fireEvent.click(screen.getByRole("button", { name: "Turn the camera" }));
    expect(plugin.turn).toHaveBeenCalledWith({ front: true });
    await say("shotState", { ...lens, front: true, canTurn: true, hasFlash: false });
    expect(screen.queryByRole("button", { name: /Flash/ })).toBeNull();
  });

  it("should tell the phone its flash with every opening: that one remembers the last screen's", async () => {
    await open();
    expect(plugin.open).toHaveBeenLastCalledWith(expect.objectContaining({ flash: "off" }));
    fireEvent.click(screen.getByRole("button", { name: "Flash off" }));
    await say("shotState", { state: "failed" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(plugin.open).toHaveBeenCalledTimes(2);
    expect(plugin.open).toHaveBeenLastCalledWith(expect.objectContaining({ flash: "auto" }));
  });
});
