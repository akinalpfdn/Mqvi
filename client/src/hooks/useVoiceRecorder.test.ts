import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useVoiceRecorder } from "./useVoiceRecorder";

vi.mock("../utils/devicePermissions", () => ({ ensureMicPermission: async () => true }));

afterEach(() => { vi.unstubAllGlobals(); });

function mockCapture() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const start = vi.fn();
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return true; }
    start = start;
    stop() {}
  });
  return { start, stop, getUserMedia, stream };
}

it("releases late microphone access when the hold was cancelled during startup", async () => {
  const capture = mockCapture();
  let grant: (stream: typeof capture.stream) => void;
  capture.getUserMedia.mockReturnValueOnce(new Promise((resolve) => { grant = resolve; }));
  const { result } = renderHook(useVoiceRecorder);
  await act(async () => {
    const starting = result.current.start();
    await Promise.resolve();
    expect(capture.getUserMedia).toHaveBeenCalledOnce();
    result.current.cancel();
    grant(capture.stream);
    expect(await starting).toBe(false);
  });
  expect(capture.stop).toHaveBeenCalledOnce();
  expect(capture.start).not.toHaveBeenCalled();
});

it("frees the microphone and allows retry when the recorder cannot start", async () => {
  const capture = mockCapture();
  capture.start.mockImplementationOnce(() => { throw new DOMException("Cannot start"); });
  const { result } = renderHook(useVoiceRecorder);
  await act(async () => { expect(await result.current.start()).toBe(false); });
  expect(capture.stop).toHaveBeenCalledOnce();
  await act(async () => { expect(await result.current.start()).toBe(true); });
  expect(result.current.state).toBe("recording");
});
