import type { StoreApi } from "zustand";
import type { P2PCallStore } from "../p2pCallStore";

// A mobile WebView can suspend timers while native audio continues. Count elapsed
// seconds from acceptance, including the part before an adopted call was restored.
export function callClock(set: StoreApi<P2PCallStore>["setState"], id: string, acceptedAt = Date.now()) {
  const start = Number.isFinite(acceptedAt) ? Math.min(acceptedAt, Date.now()) : Date.now();
  const elapsed = () => Math.max(0, Math.floor((Date.now() - start) / 1000));
  return {
    callDuration: elapsed(),
    _durationInterval: setInterval(() => {
      set((state) => state.activeCall?.id === id ? { callDuration: elapsed() } : state);
    }, 1000),
  };
}
