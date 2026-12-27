import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { CameraEffectError } from "./effectSession";
import { syncNativeCameraEffect } from "./nativeCameraEffect";

type Sent = { key: string; kind: string; landscape?: string; portrait?: string };
const h = vi.hoisted(() => ({ set: vi.fn(), offered: true }));
vi.mock("../utils/nativePlugins", () => ({ NativeVoice: { setCameraEffect: h.set } }));
vi.mock("./effectSupport", () => ({ offersCameraEffects: () => h.offered, cameraEffectBlocker: () => null }));

beforeEach(() => {
  h.offered = true;
  h.set.mockReset().mockResolvedValue({ needsImages: false });
  vi.stubGlobal("fetch", async () => ({
    ok: true, headers: new Headers({ "content-type": "image/webp" }), blob: async () => new Blob(["image"]),
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it("should send both orientations only when the app does not hold them", async () => {
  h.set.mockResolvedValueOnce({ needsImages: true });
  useCameraEffectStore.setState({ effect: "office" });
  await syncNativeCameraEffect();
  const [asked, sent] = h.set.mock.calls.map(([call]) => call as Sent);
  expect(asked).toEqual({ key: asked.key, kind: "image" });
  expect(sent).toEqual({ key: asked.key, kind: "image", landscape: btoa("image"), portrait: btoa("image") });
  await syncNativeCameraEffect();
  expect(h.set).toHaveBeenCalledTimes(3);
});

it("should end on the last choice when the first is still on its way", async () => {
  let answer!: (value: { needsImages: boolean }) => void;
  h.set.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  useCameraEffectStore.setState({ effect: "blur" });
  const first = syncNativeCameraEffect();
  await vi.waitFor(() => expect(h.set).toHaveBeenCalledOnce());
  useCameraEffectStore.setState({ effect: "none" });
  const second = syncNativeCameraEffect();
  expect(h.set).toHaveBeenCalledOnce();
  answer({ needsImages: false });
  await Promise.all([first, second]);
  expect(h.set.mock.calls.map(([call]) => (call as Sent).kind)).toEqual(["blur", "none"]);
});

it("should reject when the app refuses the choice, and work again afterwards", async () => {
  useCameraEffectStore.setState({ effect: "blur" });
  h.set.mockRejectedValueOnce(new Error("unusable"));
  await expect(syncNativeCameraEffect()).rejects.toBeInstanceOf(CameraEffectError);
  await expect(syncNativeCameraEffect()).resolves.toBeUndefined();
});
