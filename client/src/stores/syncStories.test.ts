/** Random stories of several devices against a model server; see test/sync/story.ts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceFetch } from "../test/sync/device";
import { Story } from "../test/sync/story";
import { deviceCache } from "../test/sync/world";

vi.mock("../cache/cacheBackend", async (original) => ({
  ...(await original<typeof import("../cache/cacheBackend")>()),
  // Read when used: every app loads this module anew, and there is one simulated world.
  get indexedDBBackend() { return deviceCache; },
}));

// VITE_SYNC_FROM=7 VITE_SYNC_RUNS=1 repeats story 7 alone.
const { VITE_SYNC_FROM: from, VITE_SYNC_RUNS: runs } = import.meta.env;
const seeds = Array.from({ length: Number(runs ?? 5) }, (_, n) => Number(from ?? 1) + n);

let story: Story | undefined;

afterEach(() => {
  story?.close();
  story = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function tell(seed: number) {
  // For each story: closing one takes them away.
  vi.stubGlobal("electronAPI", {
    setFileAuthToken: () => Promise.resolve(), clearFileAuthToken: () => Promise.resolve(), flashFrame: () => {},
  });
  vi.stubGlobal("fetch", deviceFetch);
  story = new Story(seed);
  const { complaints } = story;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      // Failed requests are part of the story. Only here is one page loaded several times, and
      // without the IndexedDB that holds the texts of encrypted messages.
      const expected = /^(\[apiClient\]|Capacitor plugin .* already registered|\[(dm|chat)\] Failed to evict)/.test(String(parts[0]));
      if ((level === "warn" || level === "error") && !expected) complaints.push(parts.map(String).join(" "));
    });
  }
  await story.run(2, 60);
  return story.trace;
}

describe("devices under random failures", () => {
  it.each(seeds)("should end equal to the server in story %i", async (seed) => {
    await tell(seed);
  }, 60_000);

  it("should tell the same story again when the seed is the same", async () => {
    const once = await tell(1);
    story?.close();
    expect(await tell(1)).toEqual(once);
  }, 60_000);
});
