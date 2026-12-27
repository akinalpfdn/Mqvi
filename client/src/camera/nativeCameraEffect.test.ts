import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { CameraEffectError } from "./effectSession";
import { syncNativeCameraEffect } from "./nativeCameraEffect";

type Sent = { key: string; kind: string; landscape?: string; portrait?: string };
const h = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("../utils/nativePlugins", () => ({ NativeVoice: { setCameraEffect: h.set } }));

const image = () => ({
  ok: true, headers: new Headers({ "content-type": "image/webp" }), blob: async () => new Blob(["image"]),
});
const kinds = () => h.set.mock.calls.map(([call]) => (call as Sent).kind);

beforeEach(() => {
  h.set.mockReset().mockResolvedValue({ needsImages: false });
  vi.stubGlobal("fetch", async () => image());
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
  await first;
  expect(kinds().slice(0, 2)).toEqual(["blur", "none"]);
  await second;
  expect(kinds().at(-1)).toBe("none");
});

it("should reject when the app refuses the choice, and work again afterwards", async () => {
  useCameraEffectStore.setState({ effect: "blur" });
  h.set.mockRejectedValueOnce(new Error("unusable"));
  await expect(syncNativeCameraEffect()).rejects.toBeInstanceOf(CameraEffectError);
  await expect(syncNativeCameraEffect()).resolves.toBeUndefined();
});

it("should neither wait for images given up meanwhile nor report their failure", async () => {
  let fail!: (error: Error) => void;
  vi.stubGlobal("fetch", () => new Promise((_, reject) => { fail = reject; }));
  h.set.mockResolvedValueOnce({ needsImages: true });
  useCameraEffectStore.setState({ effect: "seaside" });
  const sent = syncNativeCameraEffect();
  await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  useCameraEffectStore.setState({ effect: "none" });
  await expect(sent).resolves.toBeUndefined();
  expect(kinds()).toEqual(["image", "none"]);
  fail(new Error("offline"));
});

it("should send the images after a choice that left and came back during the download", async () => {
  h.set.mockResolvedValueOnce({ needsImages: true }).mockResolvedValueOnce({ needsImages: true });
  const fetched = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockImplementation(async () => image());
  vi.stubGlobal("fetch", fetched);
  useCameraEffectStore.setState({ effect: "office" });
  const sent = syncNativeCameraEffect();
  await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
  useCameraEffectStore.setState({ effect: "none" });
  useCameraEffectStore.setState({ effect: "office" });
  await sent;
  expect((h.set.mock.calls.at(-1)![0] as Sent).landscape).toBeTruthy();
});

it("should not report a choice the app refused after it was given up", async () => {
  let refuse!: (error: Error) => void;
  h.set.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
  useCameraEffectStore.setState({ effect: "blur" });
  const sent = syncNativeCameraEffect();
  await vi.waitFor(() => expect(h.set).toHaveBeenCalledOnce());
  useCameraEffectStore.setState({ effect: "none" });
  refuse(new Error("unusable"));
  await expect(sent).resolves.toBeUndefined();
  expect(kinds()).toEqual(["blur", "none"]);
});
