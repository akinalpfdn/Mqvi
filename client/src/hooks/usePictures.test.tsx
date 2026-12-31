/** Where a picture comes from, for everything that asks for one outside of a message. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ hasCamera: true, probe: vi.fn(), copy: vi.fn(), render: vi.fn(), cancel: vi.fn(), discard: vi.fn() }));
vi.mock("@capacitor/core", async (load) => {
  const real = await load<typeof import("@capacitor/core")>();
  return {
    ...real,
    registerPlugin: (name: string) => (name === "VideoEdit" ? { ...phone, addListener: async () => ({ remove: async () => {} }) }
      : name === "ShotCamera" ? { discard: phone.discard } : real.registerPlugin(name)),
  };
});
vi.mock("../native/shotCamera", async (load) => ({ ...await load<typeof import("../native/shotCamera")>(), hasShotCamera: () => phone.hasCamera }));
vi.mock("../native/videoEdit", async (load) => ({ ...await load<typeof import("../native/videoEdit")>(), hasVideoEdit: () => true }));
const picker = vi.hoisted(() => ({ supportsNativePicker: vi.fn(), pickNative: vi.fn() }));
vi.mock("../utils/nativePicker", () => picker);
const files = vi.hoisted(() => ({ openPhoto: vi.fn(), finishPhoto: vi.fn(), withoutPlace: vi.fn(async (file: File) => file) }));
vi.mock("../utils/photoFile", () => files);

import i18n from "../i18n";
import { useShotCameraStore, type ShotResult } from "../stores/shotCameraStore";
import { useToastStore } from "../stores/toastStore";
import { useUIStore } from "../stores/uiStore";
import { handleBack } from "../utils/backStack";
import { usePictures } from "./usePictures";

type Options = Parameters<typeof usePictures>[0];
const onFiles = vi.fn<Options["onFiles"]>();
const openCamera = vi.fn();
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const picture = (name: string, type = "image/jpeg") => new File(["x"], name, { type });
const film = { path: "/shots/v.mp4", name: "v.mp4", size: 3, mimeType: "video/mp4", from: "camera" as const };
const brought = (...media: unknown[]) => ({ media, skipped: [], oversized: [], surplus: [] });
const toasts = () => useToastStore.getState().toasts.map((t) => t.message);
const got = () => onFiles.mock.calls.map(([all]) => all.map((file) => file.name));

function Asking(options: Partial<Options>) {
  const { open, sources } = usePictures({ label: "Picture", accept: "image/jpeg,image/png", onFiles, ...options });
  return <div><button onClick={open}>ask</button>{sources}</div>;
}
async function ask(source: string, options: Partial<Options> = {}) {
  render(<Asking {...options} />);
  fireEvent.click(screen.getByRole("button", { name: "ask" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Picture" })).getByRole("button", { name: source }));
  await settle();
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  phone.hasCamera = true;
  phone.probe.mockResolvedValue({ width: 100, height: 200, durationMs: 1000, hasSound: true, isPlain: true, frames: [] });
  phone.cancel.mockResolvedValue(undefined);
  phone.discard.mockResolvedValue(undefined);
  picker.supportsNativePicker.mockReturnValue(true);
  files.openPhoto.mockImplementation(async () => ({ width: 10, height: 10, close: vi.fn() }));
  files.finishPhoto.mockImplementation(async (file: File) => new File(["y"], file.name.replace(".heic", ".jpg"), { type: "image/jpeg" }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(["abc"]) })));
  useShotCameraStore.setState({ open: openCamera });
  useUIStore.setState({ singleConversation: true });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("usePictures", () => {
  it("should open the file dialog at once on a computer, and hand on what is chosen", () => {
    picker.supportsNativePicker.mockReturnValue(false);
    useUIStore.setState({ singleConversation: false });
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render(<Asking />);
    fireEvent.click(screen.getByRole("button", { name: "ask" }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByLabelText("Picture"), { target: { files: [picture("a.jpg")] } });
    expect(got()).toEqual([["a.jpg"]]);
  });

  it("should ask the gallery for photos alone, and make a phone's own format one that everyone can open", async () => {
    picker.pickNative.mockResolvedValueOnce(brought(picture("a.heic", "image/heic")));
    await ask("Gallery");
    expect(picker.pickNative).toHaveBeenCalledWith("images", 1, { maxBytes: 100 * 1024 * 1024 }, true);
    expect(got()).toEqual([["a.jpg"]]);
  });

  it("should open the app's own camera for photos, within the room and the limit there is", async () => {
    openCamera.mockResolvedValueOnce({ files: [picture("a.jpg")], system: false });
    await ask("Camera", { maxFiles: 3, maxBytes: 500 });
    expect(openCamera).toHaveBeenCalledWith({ maxFiles: 3, maxBytes: 500, photosOnly: true });
    expect(files.finishPhoto.mock.lastCall?.[3]).toBe(500);
    expect(got()).toEqual([["a.jpg"]]);
  });

  it("should fall back to the phone's camera app when the own one does not open", async () => {
    const opened: (string | null)[] = [];
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) { opened.push(this.getAttribute("capture")); });
    openCamera.mockResolvedValueOnce({ files: [], system: true });
    await ask("Camera");
    expect(opened).toEqual(["environment"]);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("should take videos only where they are wanted, and take them off the phone after", async () => {
    openCamera.mockResolvedValueOnce({ files: [film], system: false });
    await ask("Camera", { accept: "image/jpeg,video/*" });
    expect(openCamera).toHaveBeenCalledWith(expect.objectContaining({ photosOnly: false }));
    expect(got()).toEqual([["v.mp4"]]);
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/v.mp4" }]]);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("should stop a video that is being made ready with the phone's Back, and give nothing", async () => {
    phone.probe.mockResolvedValue({ width: 100, height: 200, durationMs: 1000, hasSound: true, isPlain: false, frames: [] });
    let refuse: (why: unknown) => void = () => {};
    phone.render.mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
    phone.cancel.mockImplementation(async () => refuse({ code: "cancelled" }));
    openCamera.mockResolvedValueOnce({ files: [film], system: false });
    await ask("Camera", { accept: "image/jpeg,video/*" });
    act(() => { handleBack(); });
    await settle();
    expect(onFiles).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/v.mp4" }]]);
  });

  it("should name a file of the wrong kind, and leave a GIF as it is", async () => {
    picker.pickNative.mockResolvedValueOnce(brought(picture("notes.pdf", "application/pdf"), picture("cat.gif", "image/gif")));
    await ask("Files", { accept: "image/*", maxFiles: 5 });
    expect(files.finishPhoto).not.toHaveBeenCalled();
    expect(got()).toEqual([["cat.gif"]]);
    expect(toasts().join()).toContain("notes.pdf");
  });

  it("should refuse a video for a picture before anything is made of it", async () => {
    picker.pickNative.mockResolvedValueOnce(brought(film));
    await ask("Files");
    expect(phone.probe).not.toHaveBeenCalled();
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/v.mp4" }]]);
    expect(toasts().join()).toContain("v.mp4");
  });

  it("should close the camera with the dialog that asked, and keep nothing", async () => {
    let bring!: (result: ShotResult) => void;
    openCamera.mockReturnValueOnce(new Promise((resolve) => { bring = resolve; }));
    const withdraw = vi.spyOn(useShotCameraStore.getState(), "withdraw");
    await ask("Camera", { accept: "image/jpeg,video/*" });
    cleanup();
    expect(withdraw).toHaveBeenCalledWith(openCamera.mock.lastCall?.[0]);
    await act(async () => bring({ files: [film], system: false }));
    expect(onFiles).not.toHaveBeenCalled();
    expect(phone.discard.mock.calls).toEqual([[{ path: "/shots/v.mp4" }]]);
  });

  it("should make ready what a browser or the phone's camera app brings too, and refuse by name what cannot be made to fit", async () => {
    openCamera.mockResolvedValueOnce({ files: [], system: true });
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    await ask("Camera", { accept: "image/*", maxFiles: 5, maxBytes: 3 });
    fireEvent.change(document.querySelector("input[capture]")!, { target: { files: [new File(["12345"], "place.jpg", { type: "image/jpeg" })] } });
    // Chosen while the first is still being made ready.
    fireEvent.change(document.querySelector("input:not([capture])")!, { target: { files: [new File(["12345"], "cat.gif", { type: "image/gif" }), picture("b.jpg")] } });
    await settle();
    await settle();
    expect(files.finishPhoto.mock.calls.map(([file, , , maxBytes]) => [file.name, maxBytes])).toEqual([["place.jpg", 3], ["b.jpg", 3]]);
    expect(got()).toEqual([["place.jpg"], ["b.jpg"]]);
    expect(toasts().join()).toContain("cat.gif");
  });

  it("should hand on the others when one cannot be made ready, and say so once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    files.finishPhoto.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("broken"));
    picker.pickNative.mockResolvedValueOnce(brought(picture("a.jpg"), picture("b.jpg"), picture("c.jpg")));
    await ask("Gallery", { maxFiles: 5 });
    expect(got()).toEqual([["c.jpg"]]);
    expect(toasts()).toEqual(["The photo could not be prepared. Please try again."]);
  });

  it("should refuse a video that nobody can work on once its size is known and too large", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    phone.probe.mockRejectedValue({ code: "failed" });
    picker.pickNative.mockResolvedValueOnce(brought({ ...film, from: "gallery", size: 0 }));
    await ask("Gallery", { accept: "image/jpeg,video/*", maxBytes: 2 });
    expect(onFiles).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["This video could not be read."]);
  });

  it("should say so when a photo cannot be made ready", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    files.finishPhoto.mockResolvedValueOnce(null);
    picker.pickNative.mockResolvedValueOnce(brought(picture("a.jpg")));
    await ask("Gallery");
    expect(onFiles).not.toHaveBeenCalled();
    expect(toasts()).toEqual(["The photo could not be prepared. Please try again."]);
  });
});
