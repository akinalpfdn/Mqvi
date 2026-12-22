import { afterEach, expect, it, vi } from "vitest";
import { liftMedia, mediaBounds } from "./mediaDragMotion";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const tile = document.createElement("div");
  tile.dataset.mediaName = "Peer";
  const surface = document.createElement("button");
  surface.className = "voice-camera-button";
  const video = document.createElement("video");
  video.className = "call-camera local";
  Object.defineProperties(video, {
    readyState: { value: 4 }, videoWidth: { value: 3840 }, videoHeight: { value: 2160 },
  });
  surface.append(video);
  tile.append(surface);
  document.body.append(tile);
  surface.getBoundingClientRect = () => new DOMRect(0, 0, 800, 450);
  const context: Pick<CanvasRenderingContext2D, "drawImage"> = { drawImage: () => undefined };
  const drawImage = vi.spyOn(context, "drawImage");
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(context as CanvasRenderingContext2D);
  return { tile, surface, video, getContext, drawImage };
}

it("draws one bounded, mirrored snapshot and never animates the LiveKit renderer", () => {
  const { tile, surface, video, drawImage } = fixture();
  const preview = liftMedia(tile, 400, 225);
  const card = document.querySelector<HTMLElement>(".media-drag-preview")!;
  const canvas = card.querySelector("canvas")!;
  expect(canvas.width).toBeLessThanOrEqual(560);
  expect(canvas.height).toBeLessThanOrEqual(360);
  expect(canvas).toHaveClass("local");
  expect(drawImage).toHaveBeenCalledWith(video, 0, 0, canvas.width, canvas.height);
  const start = card.style.translate;
  for (let i = 0; i < 100; i++) preview.move(510 + i, 250);
  expect(card.style.translate).not.toBe(start);
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(surface.style.cssText).toBe("");
  expect(tile.querySelector("video")).toBe(video);
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  Object.defineProperty(card, "animate", { value: animate });
  preview.land(true);
  expect(animate).toHaveBeenCalledOnce();
  expect(surface.style.cssText).toBe("");
  animate.mock.results[0].value.onfinish();
  expect(card.isConnected).toBe(false);
  expect(canvas.width).toBe(0);
});

it("releases the snapshot immediately on reduced motion or teardown", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { tile } = fixture();
  const preview = liftMedia(tile, 400, 225);
  const card = document.querySelector<HTMLElement>(".media-drag-preview")!;
  const animate = vi.fn();
  Object.defineProperty(card, "animate", { value: animate });
  preview.move(210, 135);
  preview.land(true);
  expect(animate).not.toHaveBeenCalled();
  expect(card.isConnected).toBe(false);
  liftMedia(tile, 400, 225).dispose();
  expect(document.querySelector(".media-drag-preview")).toBeNull();
});

it("uses the label alone when native video has no DOM frame or snapshotting fails", () => {
  const { tile, video, drawImage, getContext } = fixture();
  drawImage.mockImplementationOnce(() => { throw new DOMException("No current frame"); });
  const preview = liftMedia(tile, 100, 100);
  expect(document.querySelector(".media-drag-label")).toHaveTextContent("Peer");
  expect(document.querySelector("canvas")).toBeNull();
  preview.dispose();
  video.remove();
  const native = liftMedia(tile, 100, 100);
  expect(getContext).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".media-drag-label")).toHaveTextContent("Peer");
  native.land(false);
  expect(document.querySelector(".media-drag-preview")).toBeNull();
});

it("lifts only the visible video in a letterboxed panel and keeps the panel when dimensions are unknown", () => {
  const share = document.createElement("div");
  share.dataset.shareId = "screen";
  const video = document.createElement("video");
  share.append(video);
  const rect = new DOMRect(10, 20, 480, 680);
  expect(mediaBounds(share, rect)).toBe(rect);
  Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 } });
  expect(mediaBounds(share, rect)).toMatchObject({ left: 10, top: 225, width: 480, height: 270 });
});
