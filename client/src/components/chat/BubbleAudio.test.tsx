import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../i18n";
import BubbleAudio from "./BubbleAudio";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function clip() {
  return { id: "1", filename: "voice.webm", file_size: 4, mime_type: "audio/webm", file_url: "/note" };
}

function setup() {
  const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
  vi.stubGlobal("fetch", fetch);
  const decode = vi.fn().mockResolvedValue({
    duration: 4,
    getChannelData: () => new Float32Array([0, .25, .5, 0]),
  });
  vi.stubGlobal("OfflineAudioContext", class { decodeAudioData = decode; });
  let notify: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  return { fetch, decode, visible: (isIntersecting: boolean) => act(async () => notify?.([{ isIntersecting }])) };
}

function metadata(duration: number) {
  const audio = document.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { configurable: true, value: duration });
  fireEvent.loadedMetadata(audio);
}

it.each([311, Infinity])("skips automatic analysis of large audio with duration %s", async (duration) => {
  const { fetch, visible } = setup();
  render(<BubbleAudio src="/song" attachment={{ ...clip(), file_size: 2 * 1024 * 1024 }} onOpen={vi.fn()} />);
  await visible(true);
  expect(fetch).not.toHaveBeenCalled();
  metadata(duration);
  await visible(true);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Play audio")).toBeEnabled();
});

it("bounds streamed bytes even without a content length", async () => {
  const { fetch, decode, visible } = setup();
  fetch.mockResolvedValueOnce(new Response(new Uint8Array(1024 * 1024 + 1)));
  render(<BubbleAudio src="/note" attachment={clip()} onOpen={vi.fn()} />);
  metadata(Infinity);
  await visible(true);
  expect(fetch).toHaveBeenCalledOnce();
  expect(decode).not.toHaveBeenCalled();
});

it("analyzes only visible clips, seeks through the waveform and reuses the envelope on remount", async () => {
  const { fetch, decode, visible } = setup();
  const attachment = clip();
  const element = <BubbleAudio src="/note" attachment={attachment} onOpen={vi.fn()} />;
  const view = render(element);
  metadata(4);
  await visible(false);
  expect(fetch).not.toHaveBeenCalled();
  await visible(true);
  expect(await screen.findByText("0:04")).toBeVisible();
  const audio = view.container.querySelector("audio")!;
  const slider = screen.getByRole("slider");
  fireEvent.change(slider, { target: { value: "2" } });
  expect(audio.currentTime).toBe(2);
  expect(slider).toHaveValue("2");
  expect(view.container.querySelector(".voice-wave-played")).toHaveStyle({ clipPath: "inset(0 50% 0 0)" });
  fireEvent.ended(audio);
  expect(slider).toHaveValue("0");
  view.unmount();
  render(element);
  expect(screen.getByText("0:04")).toBeVisible();
  expect(decode).toHaveBeenCalledOnce();
});

it("does not analyze legacy encrypted audio before play or request the encrypted URL", async () => {
  const { fetch } = setup();
  vi.stubGlobal("IntersectionObserver", undefined);
  const load = vi.fn().mockResolvedValue("blob:decrypted");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  render(<BubbleAudio attachment={clip()} load={load} onOpen={vi.fn()} fileMeta={{
    key: "k", iv: "iv", digest: "d", filename: "audio.webm", originalSize: 4, mimeType: "audio/webm",
  }} />);
  expect(load).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
  metadata(Infinity);
  expect(await screen.findByText("0:04")).toBeVisible();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("blob:decrypted", expect.anything());
});

it.each(["codec", "duration"])("remembers a permanent %s rejection only for this attachment", async (reason) => {
  const { fetch, decode, visible } = setup();
  if (reason === "codec") decode.mockRejectedValueOnce(new DOMException("unsupported", "EncodingError"));
  else decode.mockResolvedValueOnce({ duration: 400, getChannelData: () => new Float32Array() });
  const attachment = clip();
  const view = render(<BubbleAudio src="/note" attachment={attachment} onOpen={vi.fn()} />);
  metadata(Infinity);
  await visible(true);
  await visible(false);
  await visible(true);
  view.unmount();
  const again = render(<BubbleAudio src="/note" attachment={attachment} onOpen={vi.fn()} />);
  metadata(Infinity);
  await visible(true);
  expect(fetch).toHaveBeenCalledOnce();
  expect(decode).toHaveBeenCalledOnce();
  again.unmount();
  render(<BubbleAudio src="/note" attachment={clip()} onOpen={vi.fn()} />);
  metadata(4);
  await visible(true);
  expect(decode).toHaveBeenCalledTimes(2);
});

it("retries a transient failure on the next appearance", async () => {
  const { fetch, decode, visible } = setup();
  fetch.mockRejectedValueOnce(new TypeError("offline"));
  render(<BubbleAudio src="/note" attachment={clip()} onOpen={vi.fn()} />);
  metadata(4);
  await visible(true);
  await visible(false);
  await visible(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledOnce();
});

it("abandons an off-screen fetch and keeps playback available if analysis fails", async () => {
  const { decode, visible } = setup();
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  let signal: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce((_: string, options: RequestInit) => {
    signal = options.signal ?? undefined;
    return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("cancelled"))));
  }).mockResolvedValue(new Response(new Uint8Array([1]))));
  decode.mockRejectedValueOnce(new Error("unsupported"));
  render(<BubbleAudio src="/note" attachment={clip()} onOpen={vi.fn()} />);
  metadata(4);
  await visible(true);
  await visible(false);
  expect(signal?.aborted).toBe(true);
  await visible(true);
  expect(decode).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
  expect(play).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
});
