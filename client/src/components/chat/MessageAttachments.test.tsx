import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as encryption from "../../crypto/fileEncryption";
import type { ChatMessage } from "../../hooks/useChatContext";
import MessageAttachments from "./MessageAttachments";

const audio = { id: "clip", file_url: "/clip.wav", filename: "clip.wav", file_size: 100, mime_type: "audio/wav" };
const encrypted = {
  id: "image", file_url: "/sealed", filename: "sealed", file_size: 100, mime_type: "application/octet-stream",
  thumb_url: "/thumb", thumb_width: 480, thumb_height: 320,
};
const meta = {
  key: "key", iv: "iv", thumbIv: "preview", filename: "example.jpg", mimeType: "image/jpeg", originalSize: 64, digest: "digest",
};
function group(attachments: ChatMessage["attachments"], secret?: typeof meta) {
  const message: ChatMessage = {
    id: "id", user_id: "peer", content: null,
    author: {
      id: "peer", username: "peer", display_name: null, avatar_url: null, status: "online",
      custom_status: null, email: null, language: "en", dm_privacy: "everyone",
      is_platform_admin: false, has_seen_download_prompt: true, has_seen_welcome: true, created_at: "",
    },
    edited_at: null, created_at: "", reply_to_id: null, referenced_message: null,
    is_pinned: false, reactions: [], attachments,
    encryption_version: secret ? 1 : 0, e2ee_file_keys: secret ? [secret] : undefined,
  };
  return <MessageAttachments message={message} phone stamp={null} openMedia={vi.fn()} />;
}

const observations = new Map<Element, (visible: boolean) => void>();
const observePane = vi.fn();
const disconnect = vi.fn();
const revoke = vi.fn();
function notify(visible: boolean, index = 0) {
  const target = document.querySelectorAll(".msg-attachments")[index];
  const callback = observations.get(target);
  if (!callback) throw new Error("Missing preview observer");
  callback(visible);
}
beforeEach(() => {
  observations.clear();
  observePane.mockClear();
  disconnect.mockClear();
  revoke.mockClear();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:full";
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void, options: IntersectionObserverInit) {
      observePane(options.root);
      this.observe = (target) => observations.set(target, (isIntersecting) => callback([{ target, isIntersecting }]));
    }
    observe: (target: Element) => void;
    disconnect = disconnect;
  });
});

afterEach(() => {
  cleanup();
  observations.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("observes each pane independently and keeps reached players mounted", () => {
  const view = render(<>
    <div className="messages-scroll">{group([audio])}{group([audio])}</div>
    <div className="messages-scroll">{group([audio])}</div>
  </>);
  const panes = document.querySelectorAll(".messages-scroll");
  expect(observePane.mock.calls.map(([pane]) => pane)).toEqual([panes[0], panes[0], panes[1]]);
  const [first, second, otherPane] = document.querySelectorAll("audio");
  expect(first).not.toHaveAttribute("src");
  act(() => notify(true));
  expect(first.getAttribute("src")).toMatch(/clip.wav$/);
  expect(second).not.toHaveAttribute("src");
  expect(disconnect).toHaveBeenCalledOnce();
  act(() => notify(true, 1));
  expect(first.getAttribute("src")).toMatch(/clip.wav$/);
  expect(second.getAttribute("src")).toMatch(/clip.wav$/);
  expect(otherPane).not.toHaveAttribute("src");
  expect(disconnect).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(disconnect).toHaveBeenCalledTimes(3);
});

it("can play before the first visibility callback without reloading on approach", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  render(group([audio]));
  const player = document.querySelector("audio");
  await act(async () => { fireEvent.click(screen.getByLabelText("Play audio")); });
  expect(player?.getAttribute("src")).toMatch(/clip.wav$/);
  expect(play).toHaveBeenCalledOnce();
  const assign = vi.spyOn(HTMLMediaElement.prototype, "src", "set");
  act(() => notify(true));
  expect(assign).not.toHaveBeenCalled();
});

it("reserves encrypted image space and cancels a late preview without downloading the original", async () => {
  let finish: (url: string) => void = () => {};
  const thumb = vi.spyOn(encryption, "decryptThumbnail").mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const full = vi.spyOn(encryption, "decryptFile");
  const view = render(group([encrypted], meta));
  expect(thumb).not.toHaveBeenCalled();
  expect(screen.getByLabelText(meta.filename)).toHaveStyle({ aspectRatio: "480 / 320" });
  act(() => notify(true));
  expect(thumb).toHaveBeenCalledOnce();
  const signal = thumb.mock.calls[0][3];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish("blob:late"));
  expect(revoke).toHaveBeenCalledWith("blob:late");
  expect(full).not.toHaveBeenCalled();
});

it("waits for a legacy image to approach before acquiring the full file", async () => {
  const full = vi.spyOn(encryption, "decryptFile").mockResolvedValue(new File([], "example.jpg"));
  render(group([{ ...encrypted, thumb_url: null, thumb_width: null, thumb_height: null }], meta));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(full).not.toHaveBeenCalled();
  act(() => notify(true));
  expect(await screen.findByAltText(meta.filename)).toHaveAttribute("src", "blob:full");
  expect(full).toHaveBeenCalledOnce();
});

it("ignores cancellation while a replacement preview loads and releases its URL on close", async () => {
  const full = vi.spyOn(encryption, "decryptFile");
  const thumb = vi.spyOn(encryption, "decryptThumbnail")
    .mockImplementationOnce((_, _key, _iv, signal) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    }))
    .mockResolvedValueOnce("blob:replacement");
  const view = render(group([encrypted], meta));
  act(() => notify(true));
  view.rerender(group([{ ...encrypted, thumb_url: "/updated" }], meta));
  expect(thumb.mock.calls[0][3]?.aborted).toBe(true);
  expect(await screen.findByAltText(meta.filename)).toHaveAttribute("src", "blob:replacement");
  expect(full).not.toHaveBeenCalled();
  view.unmount();
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:replacement");
});

it("falls back to the original only for a failed nearby image, not a failed video poster", async () => {
  vi.spyOn(encryption, "decryptThumbnail").mockRejectedValue(new Error("expired"));
  const full = vi.spyOn(encryption, "decryptFile").mockResolvedValue(new File([], "example.jpg"));
  const video = render(group([encrypted], { ...meta, mimeType: "video/mp4" }));
  await act(async () => notify(true));
  expect(full).not.toHaveBeenCalled();
  expect(screen.getByText(meta.filename)).toBeVisible();
  video.unmount();
  render(group([encrypted], meta));
  expect(full).not.toHaveBeenCalled();
  await act(async () => notify(true));
  expect(await screen.findByAltText(meta.filename)).toHaveAttribute("src", "blob:full");
  expect(full).toHaveBeenCalledOnce();
});
