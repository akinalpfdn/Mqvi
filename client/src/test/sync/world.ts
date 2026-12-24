/**
 * One clock and one source of chance for several apps in one process. Every timer and every promise
 * belongs to the app that started it, so an app can be frozen or killed without touching the others,
 * and a seed gives the same run every time.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { setImmediate } from "node:timers";
import { vi } from "vitest";
import type { CacheBackend } from "../../cache/cacheBackend";

export type Random = ReturnType<typeof seeded>;

/** mulberry32 */
export function seeded(seed: number) {
  let state = seed >>> 0;
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return {
    next,
    chance: (p: number) => next() < p,
    /** Whole, both ends included. */
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  };
}

/** What outlives an app: its localStorage and its conversation cache. */
export type Disk = { storage: Map<string, string>; cache: CacheBackend };

const running = new AsyncLocalStorage<AppProcess>();

/** One launch of an app on a device: what it started dies with it. */
export class AppProcess {
  alive = true;
  readonly disk: Disk;
  /** What came due while the app was frozen, in order. */
  private backlog: (() => void)[] | undefined;
  /** Its own chance: what an app draws must not decide what happens to it next. */
  readonly random: Random;
  private readonly world: World;
  private readonly listeners: (() => void)[] = [];

  constructor(world: World, disk: Disk) {
    this.world = world;
    this.disk = disk;
    this.random = seeded(world.random.int(0, 2 ** 31));
  }

  run<T>(task: () => T): T {
    return running.run(this, task);
  }

  /** Runs now, or once the app is thawed; never after it was killed. */
  deliver(task: () => void) {
    if (!this.alive) return;
    if (this.backlog) this.backlog.push(task);
    else this.run(task);
  }

  get frozen() {
    return this.backlog !== undefined;
  }

  freeze() {
    this.backlog ??= [];
  }

  thaw() {
    const due = this.backlog ?? [];
    this.backlog = undefined;
    for (const task of due) this.world.after(0, () => this.deliver(task));
  }

  onKill(stop: () => void) {
    this.listeners.push(stop);
  }

  kill() {
    this.alive = false;
    for (const stop of this.listeners) stop();
  }
}

export function runningApp(): AppProcess {
  const app = running.getStore();
  if (!app) throw new Error("called outside an app");
  return app;
}

/** localStorage of whichever app is running. */
const storage: Storage = {
  getItem: (key) => runningApp().disk.storage.get(key) ?? null,
  setItem: (key, value) => void runningApp().disk.storage.set(key, String(value)),
  removeItem: (key) => void runningApp().disk.storage.delete(key),
  clear: () => runningApp().disk.storage.clear(),
  key: (index) => [...runningApp().disk.storage.keys()][index] ?? null,
  get length() { return runningApp().disk.storage.size; },
};

/** Stands in for the IndexedDB backend: each app reaches its own device's records. */
export const deviceCache: CacheBackend = {
  listConversations: (partition) => runningApp().disk.cache.listConversations(partition),
  putConversation: (conversation, stillCurrent) => runningApp().disk.cache.putConversation(conversation, stillCurrent),
  deleteConversations: (keys) => runningApp().disk.cache.deleteConversations(keys),
  getShell: (partition) => runningApp().disk.cache.getShell(partition),
  putShell: (shell, stillCurrent) => runningApp().disk.cache.putShell(shell, stillCurrent),
  listPending: (partition) => runningApp().disk.cache.listPending(partition),
  putPending: (pending, stillCurrent) => runningApp().disk.cache.putPending(pending, stillCurrent),
  deletePending: (key) => runningApp().disk.cache.deletePending(key),
  clear: (keep) => runningApp().disk.cache.clear(keep),
};

export class World {
  readonly random: Random;
  /** Called after everything that ran. */
  onStep: () => void = () => {};
  private readonly clock: typeof globalThis.setTimeout;

  constructor(seed: number, startedAt: number) {
    this.random = seeded(seed);
    vi.useFakeTimers({
      now: startedAt, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
    });
    const { setTimeout: once, setInterval: every } = globalThis;
    this.clock = once;
    const owned = (task: (...args: unknown[]) => void, args: unknown[]) => {
      const app = running.getStore();
      return () => (app ? app.deliver(() => task(...args)) : task(...args));
    };
    vi.stubGlobal("setTimeout", (task: () => void, ms?: number, ...args: unknown[]) => once(owned(task, args), ms));
    vi.stubGlobal("setInterval", (task: () => void, ms?: number, ...args: unknown[]) => every(owned(task, args), ms));
    vi.stubGlobal("localStorage", storage);
    vi.spyOn(Math, "random").mockImplementation(() => running.getStore()?.random.next() ?? 0.5);
    this.ownListeners(window);
    this.ownListeners(document);
  }

  /** window and document are shared: an app hears only what is dispatched inside it. */
  private ownListeners(target: EventTarget) {
    const listen = target.addEventListener.bind(target);
    const unlisten = target.removeEventListener.bind(target);
    const wrapped = new WeakMap<object, EventListener>();
    vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: unknown, options?: unknown) => {
      const app = running.getStore();
      // The app registers functions only.
      const task = listener as EventListener;
      const run: EventListener = (event) => {
        if (running.getStore() === app) task(event);
      };
      wrapped.set(task, run);
      app?.onKill(() => unlisten(type, run));
      // Passed on as it came.
      listen(type, run, options as AddEventListenerOptions);
    });
    vi.spyOn(target, "removeEventListener").mockImplementation((type: string, listener: unknown) => {
      // As above: only functions get here.
      const run = wrapped.get(listener as EventListener);
      if (run) unlisten(type, run);
    });
  }

  /** The world's own schedule: it goes on whatever happens to an app. */
  after(ms: number, task: () => void) {
    running.exit(() => this.clock(task, ms));
  }

  /** Lets every promise that can settle do so. */
  async settle() {
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.onStep();
  }

  async advance(ms: number) {
    let reached = false;
    this.after(ms, () => { reached = true; });
    while (!reached) {
      vi.advanceTimersToNextTimer();
      await this.settle();
    }
  }

  close() {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}
