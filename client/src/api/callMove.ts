import { apiClient } from "./client";
import type { P2PCall } from "../types";

/** The user's answered 1:1 call as any of their devices may see it: no key in it. */
export function readOwnCall(signal: AbortSignal) {
  return apiClient<{ call: P2PCall | null }>("/calls/current", { signal });
}

/**
 * Takes this user's side of a running 1:1 call over from their other device, for the app behind
 * socketId. Safe to repeat: the app already holding the call gets the same answer.
 */
export function moveCall(callId: string, socketId: string, signal: AbortSignal) {
  return apiClient<P2PCall>(`/calls/${encodeURIComponent(callId)}/move`, {
    method: "POST", body: { socket_id: socketId }, signal,
  });
}
