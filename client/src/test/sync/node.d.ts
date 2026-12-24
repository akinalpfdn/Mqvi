/** The two parts of Node the simulation needs; the app itself is typed for the browser only. */
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, task: () => R): R;
    exit<R>(task: () => R): R;
    getStore(): T | undefined;
  }
}
declare module "node:timers" {
  export function setImmediate(task: () => void): unknown;
}
