import { afterEach, beforeEach, expect, it, vi } from "vitest";

const answer = (type: string, status = 200) => async () => new Response("x", { status, headers: { "content-type": type } });

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

it("should refuse the app's page served in place of a missing file, and try again later", async () => {
  const fetch = vi.fn(answer("text/html; charset=utf-8"));
  vi.stubGlobal("fetch", fetch);
  const { loadEffectRuntime } = await import("./effectAssets");
  await expect(loadEffectRuntime()).rejects.toThrow("unavailable");
  fetch.mockImplementation(answer("application/wasm"));
  await expect(loadEffectRuntime()).resolves.toHaveProperty("BackgroundProcessor");
});

it("should download the runtime once", async () => {
  const fetch = vi.fn(answer("application/wasm"));
  vi.stubGlobal("fetch", fetch);
  const { loadEffectRuntime } = await import("./effectAssets");
  await Promise.all([loadEffectRuntime(), loadEffectRuntime()]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
