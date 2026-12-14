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
  let notify: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  return { fetch, decode, visible: (isIntersecting: boolean) => act(async () => notify([{ isIntersecting }])) };
}

it("analyzes only visible clips, seeks through the waveform and reuses the envelope on remount", async () => {
  const { fetch, decode, visible } = setup();
  const attachment = clip();
  const element = <BubbleAudio src="/note" attachment={attachment} onOpen={vi.fn()} />;
  const view = render(element);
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
  expect(await screen.findByText("0:04")).toBeVisible();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("blob:decrypted", expect.anything());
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
  await visible(true);
  await visible(false);
  expect(signal?.aborted).toBe(true);
  await visible(true);
  expect(decode).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
  expect(play).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
});
