/** The parts of Node the tests need; the app itself is typed for the browser only. */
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
declare module "node:fs" {
  export function readFileSync(path: string): Uint8Array;
}
