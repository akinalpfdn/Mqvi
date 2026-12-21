/** Bound the caller even while authentication is awaiting a shared refresh.
 * Abort only this request, never the refresh other calls are waiting on. */
export async function voiceRequest<T>(run: (signal: AbortSignal) => Promise<T>, limit = 10_000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DOMException("Voice request timed out", "TimeoutError"));
      controller.abort();
    }, limit);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
