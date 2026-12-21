/**
 * The rules for getting back into voice after the connection drops.
 *
 * - A session gets two rejoins at a time. A connection that then stays up for a minute, or a join
 *   the user makes, gives them back; a connection dropping within the minute does not, which is
 *   what stops a connect-and-drop loop.
 * - A rejoin's token request is retried while the network is down, until the server would give up
 *   on the user anyway (`livekitAbsentGrace`, 90 s after the drop began). A refusal is never retried.
 */

import { voiceRequest } from "../../api/voiceTimeout";

export const MAX_REJOIN_ATTEMPTS = 2;
/** How long a connection must stay up before the rejoins it used are given back. */
export const REJOIN_STABLE_MS = 60_000;
/** How long after a drop the server still keeps the user in the channel (server livekitAbsentGrace). */
export const REJOIN_WINDOW_MS = 90_000;
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000];

export function voiceRetryDelay(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
}

export class RejoinBudget {
  private used = 0;
  private rotationUsed = false;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;

  // A server rotation disconnects everyone. Only a changed room confirmed by
  // the token endpoint qualifies, once per stable connection.
  canTryChannel(previous: string | null): boolean {
    return this.used < MAX_REJOIN_ATTEMPTS || (!!previous && !this.rotationUsed);
  }

  takeChannel(previous: string | null, next?: string): boolean {
    if (previous && next && previous !== next && !this.rotationUsed) {
      this.rotationUsed = true;
      return true;
    }
    return this.take();
  }

  /** Takes a rejoin; false when none is left. */
  take(): boolean {
    if (this.used >= MAX_REJOIN_ATTEMPTS) return false;
    this.used++;
    return true;
  }

  connected(): void {
    this.cancelStableTimer();
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.used = 0;
      this.rotationUsed = false;
    }, REJOIN_STABLE_MS);
  }

  disconnected(): void {
    this.cancelStableTimer();
  }

  joinedByUser(): void {
    this.cancelStableTimer();
    this.used = 0;
    this.rotationUsed = false;
  }

  private cancelStableTimer(): void {
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
  }
}

/** A token request's result: the token, or why there is none. */
export type TokenOutcome<T> =
  | { token: T }
  /** No answer: the network or the server is down. Worth trying again. */
  | { failure: "transient" }
  /** The server said no. Trying again changes nothing. */
  | { failure: "refused" };

/** Waits ms, or until the network comes back. */
export function waitOrOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
  });
}

/** Requests a token until it comes, the failure is not a network one, the deadline passes, or the user leaves. */
export async function retryWhileOffline<T>(opts: {
  attempt: (signal: AbortSignal) => Promise<TokenOutcome<T>>;
  deadline: number;
  shouldStop: () => boolean;
}): Promise<T | null> {
  for (let i = 0; ; i++) {
    if (opts.shouldStop()) return null;
    const remaining = opts.deadline - Date.now();
    if (remaining <= 0) return null;
    let outcome: TokenOutcome<T>;
    try {
      outcome = await voiceRequest(opts.attempt, Math.min(remaining, 10_000));
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "TimeoutError")) throw err;
      outcome = { failure: "transient" };
    }
    if (opts.shouldStop() || Date.now() >= opts.deadline) return null;
    if ("token" in outcome) return outcome.token;
    if (outcome.failure !== "transient") return null;

    const left = opts.deadline - Date.now();
    if (left <= 0) return null;
    await waitOrOnline(Math.min(voiceRetryDelay(i), left));
  }
}
