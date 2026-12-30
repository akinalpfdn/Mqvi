import { describe, it, expect, vi, beforeEach } from "vitest";

const { pickMedia, pickFiles, pickImages, discard, toJpeg, convertFileSrc, getPlatform } = vi.hoisted(() => ({
  pickMedia: vi.fn(),
  pickFiles: vi.fn(),
  pickImages: vi.fn(),
  discard: vi.fn(async () => {}),
  toJpeg: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `capacitor://localhost/_capacitor_file_${path}`),
  getPlatform: vi.fn(() => "ios"),
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { convertFileSrc, getPlatform, isNativePlatform: () => true, isPluginAvailable: () => true }, registerPlugin: () => ({ discard, toJpeg }) }));
vi.mock("@capawesome/capacitor-file-picker", () => ({ FilePicker: { pickMedia, pickFiles, pickImages } }));
vi.mock("./constants", () => ({ isCapacitor: () => true, MAX_FILE_SIZE: 100 * 1024 * 1024 }));

import { nativePathOf, pickNative, releaseNativeFile } from "./nativePicker";

/** One picked video, the shape the plugin returns for a clip recorded on the device. */
function pickerReturns(size: number) {
  pickMedia.mockResolvedValue({
    files: [
      {
        path: "file:///var/mobile/Containers/Data/Application/APP/Library/Caches/TMP/clip.mov",
        name: "clip.mov",
        mimeType: "video/quicktime",
        size,
        width: 672,
        height: 1232,
        duration: 6,
      },
    ],
  });
}

function fetchReturns(status: number, byteLength: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      status,
      ok: status >= 200 && status < 300,
      blob: async () => new Blob([new Uint8Array(byteLength)]),
    }))
  );
}

describe("pickNative", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    for (const fn of [pickMedia, pickFiles, pickImages, discard]) fn.mockReset();
    discard.mockResolvedValue(undefined);
    getPlatform.mockReturnValue("ios");
  });

  it("should accept a file served with no status when the body arrives", async () => {
    // iOS reads the picked file through a WKWebView custom scheme, which reports status 0 even on a
    // complete response. Refusing that held the whole file and told the user it was unreadable.
    pickerReturns(5_686_784);
    fetchReturns(0, 5_686_784);

    const result = await pickNative("media", 10, { maxBytes: 25 * 1024 * 1024 });

    expect(result.skipped).toEqual([]);
    expect(result.media).toHaveLength(1);
    expect((result.media[0] as File).type).toBe("video/quicktime");
    expect(result.media[0].size).toBe(5_686_784);
  });

  it("should skip a file whose body comes back empty", async () => {
    // With no status to trust, an empty read is the only signal left that the file is unreadable.
    pickerReturns(5_686_784);
    fetchReturns(0, 0);

    const result = await pickNative("media", 10, { maxBytes: 25 * 1024 * 1024 });

    expect(result.media).toEqual([]);
    expect(result.skipped).toEqual(["clip.mov"]);
  });

  it("should skip a file the local server reports as missing", async () => {
    // Android's converted URL is a real HTTP server, so there a status still means something.
    pickerReturns(5_686_784);
    fetchReturns(404, 120);

    const result = await pickNative("media", 10, { maxBytes: 25 * 1024 * 1024 });

    expect(result.media).toEqual([]);
    expect(result.skipped).toEqual(["clip.mov"]);
  });

  it("should refuse a file larger than the limit without reading it", async () => {
    pickerReturns(30 * 1024 * 1024);
    fetchReturns(0, 30 * 1024 * 1024);

    const result = await pickNative("media", 10, { maxBytes: 25 * 1024 * 1024 });

    expect(result.oversized).toEqual([{ name: "clip.mov", limit: { maxBytes: 25 * 1024 * 1024 } }]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  const entry = (name: string, mimeType: string, size = 3) => ({ path: `file:///caches/${name}`, name, mimeType, size });
  const gone = () => discard.mock.calls.map((call) => (call as unknown as [{ path: string }])[0].path);

  it("should take the picker's copy of a photo off the phone as soon as it is read", async () => {
    pickMedia.mockResolvedValue({ files: [entry("a.heic", "image/heic")] });
    fetchReturns(0, 3);
    await pickNative("media", 10, { maxBytes: 100 });
    expect(gone()).toEqual(["file:///caches/a.heic"]);
  });

  it("should bring a phone's own format as a JPEG where it is worked on, and as it is if the phone cannot make one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    pickMedia.mockResolvedValue({ files: [entry("a.HEIC", "image/heic")] });
    fetchReturns(0, 3);
    toJpeg.mockResolvedValueOnce({ path: "/shots/a.jpg", size: 3, mimeType: "image/jpeg" });
    const made = (await pickNative("media", 10, { maxBytes: 100 }, true)).media[0] as File;
    expect([made.name, made.type]).toEqual(["a.jpg", "image/jpeg"]);
    expect(gone().sort()).toEqual(["/shots/a.jpg", "file:///caches/a.HEIC"]);
    toJpeg.mockRejectedValueOnce(new Error("no decoder"));
    expect((await pickNative("media", 10, { maxBytes: 100 }, true)).media[0].name).toBe("a.HEIC");
    toJpeg.mockClear();
    await pickNative("media", 10, { maxBytes: 100 });
    expect(toJpeg).not.toHaveBeenCalled();
  });

  it("should keep a video's copy until nothing needs its picture any more", async () => {
    pickFiles.mockResolvedValue({ files: [entry("v.mov", "video/quicktime")] });
    fetchReturns(0, 3);
    const file = (await pickNative("files", 10, { maxBytes: 100 })).media[0] as File;
    expect(gone()).toEqual([]);
    expect(nativePathOf(file)).toBe("file:///caches/v.mov");
    releaseNativeFile(file);
    releaseNativeFile(file);
    expect(gone()).toEqual(["file:///caches/v.mov"]);
  });

  it("should leave nothing behind of what is refused or cannot be read", async () => {
    pickMedia.mockResolvedValue({ files: [entry("big.jpg", "image/jpeg", 200), entry("bad.jpg", "image/jpeg")] });
    fetchReturns(0, 0);
    await pickNative("media", 10, { maxBytes: 100 });
    expect(gone()).toEqual(["file:///caches/big.jpg", "file:///caches/bad.jpg"]);
  });

  it("should keep photos and videos in the order they were picked", async () => {
    pickMedia.mockResolvedValue({ files: [entry("1.jpg", "image/jpeg"), entry("2.mp4", "video/mp4", 999), entry("3.jpg", "image/jpeg")] });
    fetchReturns(0, 3);
    const { media } = await pickNative("media", 10, { maxBytes: 100 }, true);
    expect(media.map((one) => one.name)).toEqual(["1.jpg", "2.mp4", "3.jpg"]);
  });

  it("should let large photos through where they are worked on, but no GIF, which would stand still", async () => {
    pickMedia.mockResolvedValue({ files: [entry("big.jpg", "image/jpeg", 200), entry("big.gif", "image/gif", 200), entry("huge.jpg", "image/jpeg", 200 * 1024 * 1024)] });
    fetchReturns(0, 200);
    const { media, oversized } = await pickNative("media", 10, { maxBytes: 100, isEncrypted: true }, true);
    expect(media.map((one) => one.name)).toEqual(["big.jpg"]);
    expect(oversized).toEqual([
      { name: "big.gif", limit: { maxBytes: 100, isEncrypted: true } }, { name: "huge.jpg", limit: { maxBytes: 100 * 1024 * 1024 } },
    ]);
  });

  describe("when the phone does not say what a file is, or how large", () => {
    const bytes: Record<string, number[]> = {
      "a.jpg": [0xff, 0xd8, 0xff, 0xe0], "b.heic": [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63],
      "v.mp4": [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], "notes.txt": [0x68, 0x69],
    };
    const serve = () => vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true, status: 200, blob: async () => new Blob([new Uint8Array(bytes[url.split("/").at(-1)!] ?? [1, 2, 3])]),
    })));
    const unnamed = (name: string, size = 0) => ({ ...entry(name, "", size), mimeType: undefined });

    it("should read it from the file, and keep the others that were picked", async () => {
      getPlatform.mockReturnValue("android");
      serve();
      toJpeg.mockResolvedValueOnce({ path: "/shots/b.jpg", size: 3, mimeType: "image/jpeg" });
      pickMedia.mockResolvedValue({ files: [unnamed("a.jpg"), unnamed("b.heic"), unnamed("v.mp4"), entry("d.png", "image/png")] });
      const { media, skipped } = await pickNative("media", 10, { maxBytes: 100 }, true);
      expect(skipped).toEqual([]);
      expect(media.map((one) => [one.name, one instanceof File ? one.type : one.mimeType, one instanceof File])).toEqual([
        ["a.jpg", "image/jpeg", true], ["b.jpg", "image/jpeg", true], ["v.mp4", "video/mp4", false], ["d.png", "image/png", true],
      ]);
      expect(media[2].size).toBe(12);
      expect(gone()).not.toContain("file:///caches/v.mp4");
    });

    it("should take a file that nobody can name as it is", async () => {
      serve();
      pickFiles.mockResolvedValue({ files: [unnamed("notes.txt")] });
      expect((await pickNative("files", 10, { maxBytes: 100 })).media.map((one) => one.name)).toEqual(["notes.txt"]);
    });

    it("should hold a file to the limit once it is read, and not read one that is too large for any", async () => {
      fetchReturns(200, 200);
      pickFiles.mockResolvedValue({ files: [entry("big.pdf", "application/pdf", 0), unnamed("huge", 200 * 1024 * 1024)] });
      const { media, oversized } = await pickNative("files", 10, { maxBytes: 100 });
      expect([media.length, oversized.map((one) => one.name)]).toEqual([0, ["big.pdf", "huge"]]);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(gone()).toHaveLength(2);
    });
  });

  // The plugin lets the user pick a single file for any other number than none.
  it.each([
    ["android", "media", pickMedia, 5, 0], ["android", "images", pickImages, 1, 1], ["ios", "media", pickMedia, 5, 5],
    ["ios", "files", pickFiles, 5, 0], ["android", "files", pickFiles, 5, 0],
  ] as const)("should let several be picked on %s from the %s", async (platform, kind, picker, room, limit) => {
    getPlatform.mockReturnValue(platform);
    picker.mockResolvedValue({ files: [] });
    await pickNative(kind, room, { maxBytes: 100 });
    expect(picker).toHaveBeenCalledWith({ readData: false, limit });
  });

  it("should not read what is picked beyond the room, and name it", async () => {
    pickFiles.mockResolvedValue({ files: ["1", "2", "3"].map((name) => entry(name, "image/jpeg")) });
    fetchReturns(0, 3);
    const { media, surplus } = await pickNative("files", 2, { maxBytes: 100 });
    expect([media.length, surplus]).toEqual([2, [{ name: "3" }]]);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(gone()).toHaveLength(3);
  });
});
