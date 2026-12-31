/** iPhones that stay on iOS 15 run this code too, and the build leaves newer syntax and functions as they are. */
import { expect, it, vi } from "vitest";

const sources = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
const uses = (what: RegExp, except: string[] = []) =>
  Object.entries(sources).filter(([file, text]) => what.test(text) && !except.some((one) => file.endsWith(one))).map(([file]) => file);

it("should have no lookbehind: Safari before 16.4 refuses the whole file it is in, and the app stays white", () => {
  expect(Object.keys(sources).length).toBeGreaterThan(300);
  expect(uses(/\(\?<[=!]/)).toEqual([]);
});

it("should draw round corners itself: a canvas can from Safari 16 on", () => {
  expect(uses(/\.roundRect\(/)).toEqual([]);
});

it("should open pictures the right way up in one place, which knows what Safari before 17 cannot", () => {
  expect(uses(/imageOrientation:/, ["/openPicture.ts"])).toEqual([]);
});

it("should bring a signal that ends by itself where there is none", async () => {
  vi.useFakeTimers();
  const own = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  Reflect.deleteProperty(AbortSignal, "timeout");
  try {
    vi.resetModules();
    await import("../utils/olderSafari");
    const signal = AbortSignal.timeout(100);
    vi.advanceTimersByTime(99);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect((signal.reason as DOMException).name).toBe("TimeoutError");
  } finally {
    vi.useRealTimers();
    if (own) Object.defineProperty(AbortSignal, "timeout", own);
  }
});
