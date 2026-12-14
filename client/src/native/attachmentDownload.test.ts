import { afterEach, expect, it, vi } from "vitest";
import { downloadAttachment } from "./attachmentDownload";
import { MAX_FILE_SIZE } from "../utils/constants";

const saver = vi.hoisted(() => ({
  append: vi.fn(), save: vi.fn(), discard: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@capacitor/core", async (original) => ({
  ...await original<typeof import("@capacitor/core")>(), registerPlugin: () => saver,
}));

function respond(blob: Blob, ok = true) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok, headers: new Headers({ "Content-Length": String(blob.size) }), blob: async () => blob,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("exports the original bytes in order without sending the signed URL through the bridge", async () => {
  const bytes = new Uint8Array(262147);
  bytes.set([0, 128, 255], 262144);
  respond(new Blob([bytes], { type: "video/mp4" }));
  let received = "";
  saver.append.mockImplementation(async ({ id, offset }) => {
    expect(offset).toBe(received.length);
    received += atob(Reflect.get(window, "__mqviDownload_" + id + "_" + offset));
  });
  saver.save.mockResolvedValue({ destination: "downloads" });
  await expect(downloadAttachment("https://example.invalid/file?sig=secret", "../a/b.mp4", ""))
    .resolves.toBe("downloads");
  expect(saver.append).toHaveBeenCalledTimes(2);
  expect(received).toBe("\0".repeat(262144) + "\0\x80\xff");
  expect(saver.save).toHaveBeenCalledWith({
    id: expect.stringMatching(/^[0-9a-f]{32}$/), size: bytes.length, name: "b.mp4", mime: "video/mp4",
  });
  expect(Object.getOwnPropertyNames(window).some((key) => key.startsWith("__mqviDownload_"))).toBe(false);
});

it("discards a failed write, allows another attempt with decrypted bytes and handles cancellation", async () => {
  respond(new Blob(["bytes"]));
  saver.append.mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
  await expect(downloadAttachment("blob:decrypted", "a.png", "image/png")).rejects.toThrow("disk full");
  expect(saver.discard).toHaveBeenCalledWith({ id: saver.append.mock.calls[0][0].id });
  expect(saver.save).not.toHaveBeenCalled();
  expect(Object.getOwnPropertyNames(window).some((key) => key.startsWith("__mqviDownload_"))).toBe(false);
  saver.save.mockResolvedValue({ destination: "cancelled" });
  await expect(downloadAttachment("blob:decrypted", "a.png", "image/png")).resolves.toBe("cancelled");
  expect(fetch).toHaveBeenCalledWith("blob:decrypted", { redirect: "error", signal: expect.any(AbortSignal) });
});

it("rejects unavailable and oversized downloads without publishing a partial file", async () => {
  respond(new Blob(["expired"]), false);
  await expect(downloadAttachment("/expired", "a", "")).rejects.toThrow();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, headers: new Headers({ "Content-Length": String(MAX_FILE_SIZE + 1) }),
  }));
  await expect(downloadAttachment("/huge", "a", "")).rejects.toThrow();
  expect(saver.append).not.toHaveBeenCalled();
  expect(saver.save).not.toHaveBeenCalled();
});

it("streams unknown lengths and refuses to publish a truncated response", async () => {
  const bytes = new Uint8Array(262145);
  saver.append.mockResolvedValue(undefined);
  saver.save.mockResolvedValue({ destination: "downloads" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(bytes))
    .mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Length": "262146" } })));
  await expect(downloadAttachment("/a", "a", "")).resolves.toBe("downloads");
  expect(saver.append.mock.calls.map(([arg]) => arg.offset)).toEqual([0, 262144]);
  await expect(downloadAttachment("/b", "b", "")).rejects.toThrow("Incomplete");
  expect(saver.save).toHaveBeenCalledOnce();
  expect(saver.discard).toHaveBeenCalledOnce();
});

it("aborts a stalled request and releases the download slot", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", vi.fn((_url, { signal }) => new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("timeout"))))));
    const result = expect(downloadAttachment("/a", "a", "")).rejects.toThrow("timeout");
    await vi.advanceTimersByTimeAsync(60_001);
    await result;
    const abort = new AbortController();
    const next = downloadAttachment("/b", "b", "", abort.signal);
    abort.abort();
    await expect(next).resolves.toBe("cancelled");
  } finally {
    vi.useRealTimers();
  }
});

it("rejects a truncated legacy Blob before staging any bytes", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, headers: new Headers({ "Content-Length": "12" }), blob: async () => new Blob(["abc"]),
  }));
  await expect(downloadAttachment("blob:short", "a.png", "image/png")).rejects.toThrow("Incomplete");
  expect(saver.append).not.toHaveBeenCalled();
  expect(saver.save).not.toHaveBeenCalled();
});
