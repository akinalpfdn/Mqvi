import { afterEach, expect, it, vi } from "vitest";
import { SocketTimings } from "./socketTimings";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("measures time behind another event separately from a main thread pause", async () => {
  vi.useFakeTimers();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const meter = new SocketTimings();
  const send = vi.fn();
  try {
    await meter.sample(1, true, send)?.(async () => {});
    const route = meter.sample(2, false, send);
    now = 4000;
    await route?.(async () => { now += 125; });
    expect(JSON.parse(send.mock.calls[1][0]).d).toMatchObject({
      id: 2, queue_ms: 4000, handler_ms: 125, loop_ms: 3125, background: false,
    });
  } finally {
    meter.stop();
  }
});

it("never lets a late completion reset or report on a replacement socket", async () => {
  vi.useFakeTimers();
  const meter = new SocketTimings();
  const send = vi.fn();
  try {
    const old = meter.sample(1, true, send);
    meter.closing("heartbeat");
    meter.closed(1006, true);
    await vi.advanceTimersByTimeAsync(1000);
    meter.closed(1006, false);
    await vi.advanceTimersByTimeAsync(2000);
    const fresh = meter.sample(1, true, send);
    meter.visibilityChanged();
    await old?.(async () => {});
    await fresh?.(async () => {});
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][0]).d).toMatchObject({
      reconnect: "heartbeat", reconnect_ms: 3000, background: true,
    });
  } finally {
    meter.stop();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves the original handler failure even if sending its sample fails", async () => {
  const meter = new SocketTimings();
  try {
    const send = vi.fn(() => { throw new Error("socket closed"); });
    const measured = meter.sample(1, true, send);
    await expect(measured?.(async () => { throw new Error("handler failed"); })).rejects.toThrow("handler failed");
    expect(send).toHaveBeenCalledWith(expect.stringContaining('"failed":true'));
  } finally {
    meter.stop();
  }
});

it("keeps a suspended reconnect out of foreground and ignores an expired sample on the same socket", async () => {
  const meter = new SocketTimings();
  const send = vi.fn();
  try {
    meter.closed(1006, true);
    document.dispatchEvent(new Event("visibilitychange"));
    await meter.sample(1, true, send)?.(async () => {});
    expect(JSON.parse(send.mock.calls[0][0]).d).toMatchObject({ background: true, reconnect: "abnormal" });
    const expired = meter.sample(2, false, send);
    const next = meter.sample(3, false, send);
    meter.visibilityChanged();
    await expired?.(async () => {});
    await next?.(async () => {});
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][0]).d).toMatchObject({ id: 3, background: true });
  } finally {
    meter.stop();
  }
});

it("counts a freeze once when the reply runs before the overdue timer", async () => {
  vi.useFakeTimers();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const meter = new SocketTimings();
  const delays: number[] = [];
  const send = (frame: string) => delays.push(JSON.parse(frame).d.loop_ms);
  try {
    await meter.sample(1, true, send)?.(async () => { now = 4000; });
    // The first tick runs only after the reply has reported the pause.
    await vi.advanceTimersByTimeAsync(1000);
    now = 5000;
    await meter.sample(2, false, send)?.(async () => {});
    // A subsequent, independent pause must still be counted.
    now = 8000;
    await vi.advanceTimersByTimeAsync(1000);
    now = 9000;
    await vi.advanceTimersByTimeAsync(1000);
    now = 10000;
    await meter.sample(3, false, send)?.(async () => {});
    expect(delays).toEqual([3000, 0, 3000]);
  } finally {
    meter.stop();
  }
});

it("suspends only the foreground timer while hidden and resets drift on return", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const meter = new SocketTimings();
  const send = vi.fn();
  try {
    await meter.sample(1, true, send)?.(async () => {});
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60000);
    await meter.sample(2, false, send)?.(async () => {});
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(1);
    await meter.sample(3, false, send)?.(async () => {});
    await meter.sample(4, false, send)?.(async () => {});
    const replies = send.mock.calls.map(([frame]) => JSON.parse(frame).d);
    expect(replies.map(d => d.background)).toEqual([true, true, true, false]);
    expect(replies.map(d => d.loop_ms)).toEqual([0, 0, 0, 0]);
  } finally {
    meter.stop();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("uses desktop visibility across hide, reconnect and restore even with Chromium throttling disabled", async () => {
  vi.useFakeTimers();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn<(callback: (visible: boolean) => void) => () => void>().mockReturnValue(unsubscribe);
  vi.stubGlobal("electronAPI", { onWindowVisibility: subscribe });
  const meter = new SocketTimings();
  const send = vi.fn();
  try {
    const visibility = subscribe.mock.calls[0][0];
    visibility(true);
    await meter.sample(1, true, send)?.(async () => {});
    expect(vi.getTimerCount()).toBe(1);
    visibility(false);
    expect(vi.getTimerCount()).toBe(0);
    await meter.sample(2, false, send)?.(async () => {});
    meter.closed(1006, true);
    visibility(true);
    expect(vi.getTimerCount()).toBe(0);
    await meter.sample(1, true, send)?.(async () => {});
    expect(vi.getTimerCount()).toBe(1);
    visibility(true);
    await meter.sample(2, false, send)?.(async () => {});
    expect(send.mock.calls.map(([frame]) => JSON.parse(frame).d.background)).toEqual([false, true, true, false]);
    expect(subscribe).toHaveBeenCalledTimes(1);
  } finally {
    meter.stop();
    vi.unstubAllGlobals();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
