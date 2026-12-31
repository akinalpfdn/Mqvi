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

it("should leave the phone's file to whoever sends it", async () => {
  mocks.createAttachmentPreview.mockResolvedValue(null);
  mocks.extractPoster.mockResolvedValue({ data: btoa("p"), width: 1, height: 2 });
  const file = video();
  expect(await buildAttachmentPreview(file)).toMatchObject({ width: 1, height: 2 });
  expect(mocks.releaseNativeFile).not.toHaveBeenCalled();
});

it("should send without a picture when neither can make one", async () => {
  mocks.createAttachmentPreview.mockResolvedValue(null);
  mocks.extractPoster.mockRejectedValue(new Error("busy"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await buildAttachmentPreview(video())).toBeNull();
});
