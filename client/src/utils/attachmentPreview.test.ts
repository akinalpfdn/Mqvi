import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ extractPoster: vi.fn(), createAttachmentPreview: vi.fn(), nativePathOf: vi.fn(), releaseNativeFile: vi.fn() }));
vi.mock("@capacitor/core", () => ({ registerPlugin: () => ({ extractPoster: mocks.extractPoster }) }));
vi.mock("./imageEncoding", () => ({ createAttachmentPreview: mocks.createAttachmentPreview }));
vi.mock("./nativePicker", () => ({ nativePathOf: mocks.nativePathOf, releaseNativeFile: mocks.releaseNativeFile, supportsNativePicker: () => true }));
import { buildAttachmentPreview } from "./attachmentPreview";

const video = () => new File(["x"], "v.mov", { type: "video/quicktime" });
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.nativePathOf.mockReturnValueOnce("file:///v.mov");
});

it("should keep a video's picture for a second try, when the phone's file is gone", async () => {
  mocks.createAttachmentPreview.mockResolvedValue(null);
  mocks.extractPoster.mockResolvedValue({ data: btoa("p"), width: 1, height: 2 });
  const file = video();
  const first = await buildAttachmentPreview(file);
  expect(first).toMatchObject({ width: 1, height: 2 });
  expect(mocks.releaseNativeFile).toHaveBeenCalledWith(file);
  expect(await buildAttachmentPreview(file)).toBe(first);
});

it("should let the phone's file go when the page made the picture itself", async () => {
  mocks.createAttachmentPreview.mockResolvedValue({ blob: new Blob(), width: 1, height: 1 });
  const file = video();
  await buildAttachmentPreview(file);
  expect(mocks.releaseNativeFile).toHaveBeenCalledWith(file);
});

it("should keep the phone's file while there is no picture yet", async () => {
  mocks.createAttachmentPreview.mockResolvedValue(null);
  mocks.extractPoster.mockRejectedValue(new Error("busy"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await buildAttachmentPreview(video())).toBeNull();
  expect(mocks.releaseNativeFile).not.toHaveBeenCalled();
});
