/** What the app uses and Safari 15 has not. Newer syntax cannot be added like this: see test/olderSafari.test.ts. */

if (!("timeout" in AbortSignal)) {
  Object.defineProperty(AbortSignal, "timeout", {
    configurable: true,
    writable: true,
    value: (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    },
  });
}
