import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NativeAudioRoute } from "../utils/nativePlugins";
import { startNativeAudioRoutes, useNativeAudioRouteStore } from "./nativeAudioRouteStore";

const bridge = vi.hoisted(() => ({
  native: true, read: vi.fn(), select: vi.fn(), listen: vi.fn(), resume: vi.fn(),
  remove: vi.fn(), removeResume: vi.fn(),
}));
vi.mock("@capacitor/app", () => ({ App: { addListener: bridge.resume } }));
vi.mock("../utils/nativePlugins", () => ({
  usesNativeVoice: () => bridge.native,
  NativeVoice: { addListener: bridge.listen, getAudioRouteState: bridge.read, selectAudioRoute: bridge.select },
}));

const base: NativeAudioRoute = {
  generation: 1, revision: 1, status: "active", currentId: "s", pendingId: null,
  preferred: { kind: "automatic", id: "automatic" },
  devices: [
    { id: "automatic", kind: "automatic", selectable: true },
    { id: "s", kind: "speaker", selectable: true },
    { id: "b", kind: "bluetooth", selectable: true },
    { id: "x", kind: "other", selectable: false },
  ],
};
const state = useNativeAudioRouteStore.getState;
let emit: (route: NativeAudioRoute) => void;
let resume: () => void;
let stop: (() => void) | undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  bridge.native = true;
  bridge.listen.mockImplementation(async (_, fn) => {
    emit = fn;
    return { remove: bridge.remove };
  });
  bridge.resume.mockImplementation(async (_, fn) => {
    resume = fn;
    return { remove: bridge.removeResume };
  });
  bridge.read.mockResolvedValue(base);
});
afterEach(() => { stop?.(); });

async function start() {
  stop = startNativeAudioRoutes();
  await vi.waitFor(() => expect(state().route).toEqual(base));
}

it("never touches the bridge in browsers and Electron", () => {
  bridge.native = false;
  stop = startNativeAudioRoutes();
  expect(bridge.listen).not.toHaveBeenCalled();
  expect(bridge.read).not.toHaveBeenCalled();
  expect(bridge.resume).not.toHaveBeenCalled();
});

it("registers before reading, ignores late snapshots and refreshes on resume without writing", async () => {
  const read = deferred<NativeAudioRoute>();
  bridge.read.mockReturnValueOnce(read.promise);
  stop = startNativeAudioRoutes();
  await vi.waitFor(() => expect(bridge.read).toHaveBeenCalledOnce());
  expect(bridge.listen).toHaveBeenCalledWith("nativeVoiceAudioRouteChanged", expect.any(Function));
  expect(bridge.resume).toHaveBeenCalledWith("resume", expect.any(Function));
  emit({ ...base, revision: 3, currentId: "b" });
  read.resolve(base);
  await read.promise;
  expect(state().route?.currentId).toBe("b");
  bridge.read.mockResolvedValue({ ...base, generation: 2 });
  resume();
  await vi.waitFor(() => expect(state().route?.generation).toBe(2));
  emit({ ...base, revision: 9 });
  expect(state().route?.generation).toBe(2);
  expect(bridge.listen).toHaveBeenCalledOnce();
  expect(bridge.select).not.toHaveBeenCalled();
});

it("removes a late listener even if resume arrived while it was attaching", async () => {
  const pending = deferred<{ remove: () => void }>();
  bridge.listen.mockReturnValueOnce(pending.promise);
  const dispose = startNativeAudioRoutes();
  resume();
  dispose?.();
  pending.resolve({ remove: bridge.remove });
  await vi.waitFor(() => expect(bridge.remove).toHaveBeenCalledOnce());
  expect(bridge.removeResume).toHaveBeenCalledOnce();
  expect(bridge.listen).toHaveBeenCalledOnce();
  expect(bridge.read).not.toHaveBeenCalled();
});

it("only sends the latest queued choice against the newest revision", async () => {
  await start();
  const first = deferred<NativeAudioRoute>();
  bridge.select.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...base, revision: 6 });
  state().select("b", 1);
  emit({ ...base, revision: 2, pendingId: "b" });
  state().select("s", 1);
  state().select("automatic", 1);
  expect(bridge.select).toHaveBeenCalledOnce();
  emit({ ...base, revision: 5, currentId: "b", preferred: { id: "b", kind: "bluetooth" } });
  first.resolve({ ...base, revision: 3 });
  await vi.waitFor(() => expect(bridge.select).toHaveBeenCalledTimes(2));
  expect(bridge.select).toHaveBeenLastCalledWith({ id: "automatic", generation: 1, revision: 5 });
});

it.each(["replacement", "unplug", "external", "teardown"])("drops queued taps after %s", async (reason) => {
  await start();
  const first = deferred<NativeAudioRoute>();
  bridge.select.mockReturnValueOnce(first.promise);
  state().select("s", 1);
  state().select("b", 1);
  if (reason === "replacement") emit({ ...base, generation: 2 });
  if (reason === "unplug") emit({ ...base, revision: 4, devices: base.devices.slice(0, 2) });
  if (reason === "teardown") { stop?.(); stop = undefined; }
  if (reason === "external") first.reject({ code: "superseded" });
  else first.resolve({ ...base, revision: 2 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(bridge.select).toHaveBeenCalledOnce();
  expect(state().error).toBeNull();
  if (reason === "teardown") expect(state().route).toBeNull();
  if (reason === "replacement") expect(state().route?.generation).toBe(2);
});

it("rejects invalid options and refreshes the actual output on failure before retry", async () => {
  await start();
  state().select("x", 1);
  state().select("s", 0);
  state().select("missing", 1);
  expect(bridge.select).not.toHaveBeenCalled();
  bridge.read.mockResolvedValue({ ...base, revision: 4, currentId: "b" });
  bridge.select.mockRejectedValueOnce({ code: "failed" }).mockResolvedValueOnce({ ...base, revision: 5 });
  state().select("s", 1);
  await vi.waitFor(() => expect(state().error).toBe("select"));
  expect(state().route?.currentId).toBe("b");
  state().select("s", 1);
  expect(bridge.select).toHaveBeenLastCalledWith({ id: "s", generation: 1, revision: 4 });
  await vi.waitFor(() => expect(state().route?.revision).toBe(5));
  expect(state().error).toBeNull();
});

it("retries failed registration and never selects while idle", async () => {
  bridge.listen.mockRejectedValueOnce(new Error());
  stop = startNativeAudioRoutes();
  await vi.waitFor(() => expect(state().error).toBe("read"));
  bridge.read.mockResolvedValue({ ...base, status: "idle" });
  await state().refresh();
  expect(state().error).toBeNull();
  state().select("s", 1);
  expect(bridge.select).not.toHaveBeenCalled();
});
