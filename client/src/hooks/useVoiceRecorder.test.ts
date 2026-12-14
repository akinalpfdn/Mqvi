import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { voiceWaveforms } from "../utils/voiceWaveform";

vi.mock("../utils/devicePermissions", () => ({ ensureMicPermission: async () => true }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function mockCapture() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const start = vi.fn();
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return true; }
    start = start;
    state = "recording";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(["audio"]) });
        this.onstop?.();
      });
    }
  });
  return { start, stop, getUserMedia, stream };
}

it.each(["stop", "cancel", "unmount"] as const)("samples the existing mic and releases the analyser on %s", async (end) => {
  vi.useFakeTimers();
  const capture = mockCapture();
  const close = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn();
  let amplitude = 0;
  const connect = vi.fn();
  vi.stubGlobal("AudioContext", class {
    state = "running";
    close = close;
    createMediaStreamSource(stream: unknown) {
      expect(stream).toBe(capture.stream);
      return { connect, disconnect };
    }
    createAnalyser() {
      return { disconnect, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(amplitude) };
    }
  });
  const { result, unmount } = renderHook(useVoiceRecorder);
  await act(async () => { await result.current.start(); });
  act(() => vi.advanceTimersByTime(500));
  expect(result.current.levels.at(-1)).toBe(0);
  amplitude = .25;
  act(() => vi.advanceTimersByTime(500));
  expect(result.current.levels.at(-1)).toBeGreaterThan(0);
  expect(capture.getUserMedia).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledOnce();
  if (end === "unmount") unmount();
  else if (end === "cancel") await act(async () => { result.current.cancel(); });
  else await act(async () => {
    const file = await result.current.stop();
    const waveform = file && voiceWaveforms.get(file);
    expect(waveform?.durationMs).toBe(1000);
    expect(waveform?.peaks[0]).toBe(0);
    expect(waveform?.peaks.at(-1)).toBe(100);
  });
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
  expect(capture.stop).toHaveBeenCalledOnce();
});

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
