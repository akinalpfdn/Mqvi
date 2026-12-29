import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPacer } from "./pacer";

describe("a pacer", () => {
  const started: number[] = [];
  const start = (n: number) => () => { started.push(n); };
  beforeEach(() => { vi.useFakeTimers(); started.length = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it("should start a burst at once, then keep the pace, with the newest first", async () => {
    const pacer = createPacer(3, 10);
    for (let n = 1; n <= 6; n++) pacer.ask(start(n));
    expect(started).toEqual([1, 2, 3]);
    await vi.advanceTimersByTimeAsync(99);
    expect(started).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual([1, 2, 3, 6]);
    await vi.advanceTimersByTimeAsync(200);
    expect(started).toEqual([1, 2, 3, 6, 5, 4]);
  });

  it("should not start what was taken back, nor count it", async () => {
    const pacer = createPacer(1, 10);
    pacer.ask(start(1));
    pacer.ask(start(2));
    pacer.ask(start(3))();
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual([1, 2]);
  });

  it("should save up no more than a burst while nothing is asked", async () => {
    const pacer = createPacer(2, 10);
    await vi.advanceTimersByTimeAsync(60_000);
    for (let n = 1; n <= 5; n++) pacer.ask(start(n));
    expect(started).toEqual([1, 2]);
  });
});
