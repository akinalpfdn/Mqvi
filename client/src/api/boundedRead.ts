import { apiClient } from "./client";

const READ_LIMIT_MS = 15_000;

/**
 * A read bounded in time, even while it waits for a shared token refresh. A caller that no longer
 * wants the answer aborts, so a dead read frees the link.
 */
export async function boundedRead<T>(path: string, superseded?: AbortSignal) {
  const controller = new AbortController();
  let stop!: () => void; // The promise executor below assigns it before anything can call it.
  const stopped = new Promise<null>((resolve) => {
    stop = () => {
      resolve(null);
      controller.abort();
    };
  });
  const timer = setTimeout(stop, READ_LIMIT_MS);
  superseded?.addEventListener("abort", stop, { once: true });
  try {
    const result = await Promise.race([
      apiClient<T>(path, { signal: controller.signal }), stopped,
    ]);
    return result ?? { success: false, httpStatus: 408 };
  } finally {
    clearTimeout(timer);
    superseded?.removeEventListener("abort", stop);
  }
}
