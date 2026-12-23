/**
 * Sign-outs the server has not confirmed yet. The app signs out without waiting for the network, so
 * each session's refresh token is kept here until the server has ended the session: with it go the
 * device's push registration, its sockets and its calls.
 */
import * as authApi from "../../api/auth";
import { isTransientStatus } from "../../api/client";
import { SERVER_URL } from "../../utils/constants";
import { recoveryRetry } from "../../utils/recoveryRetry";

const PENDING_LOGOUT_KEY = "mqvi_pending_logout";
const LOGOUT_TIMEOUT_MS = 10_000;

/** The server is part of the record: switching servers must not hand one server's token to another. */
type PendingLogout = { server: string; token: string };

function isPendingLogout(value: unknown): value is PendingLogout {
  return typeof value === "object" && value !== null &&
    "server" in value && typeof value.server === "string" && "token" in value && typeof value.token === "string";
}

function read(): PendingLogout[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PENDING_LOGOUT_KEY) ?? "[]");
    // Older versions stored a single sign-out outside a list.
    return (Array.isArray(stored) ? stored : [stored]).filter(isPendingLogout);
  } catch {
    return [];
  }
}

function write(pending: PendingLogout[]): void {
  if (pending.length > 0) localStorage.setItem(PENDING_LOGOUT_KEY, JSON.stringify(pending));
  else localStorage.removeItem(PENDING_LOGOUT_KEY);
}

const forThisServer = () => read().filter(({ server }) => server === SERVER_URL);

export function queueServerLogout(token: string): void {
  write([...read().filter((p) => p.token !== token), { server: SERVER_URL, token }]);
}

async function send({ server, token }: PendingLogout): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGOUT_TIMEOUT_MS);
  const res = await authApi.logout(token, controller.signal).finally(() => clearTimeout(timer));
  if (res.success || !isTransientStatus(res.httpStatus)) {
    write(read().filter((p) => p.token !== token || p.server !== server));
  }
}

let retry = recoveryRetry();
let isSending = false;

/** Sends what is waiting for this server, and again for a while and when the network returns. */
export async function flushServerLogouts(): Promise<void> {
  retry.cancel();
  retry = recoveryRetry();
  await sendWaiting();
}

async function sendWaiting(): Promise<void> {
  // One that was queued meanwhile goes with the retry this run schedules at its end.
  if (isSending) return;
  isSending = true;
  try {
    await Promise.all(forThisServer().map(send));
  } finally {
    isSending = false;
  }
  if (forThisServer().length === 0) return;
  retry.schedule(() => void sendWaiting());
  window.addEventListener("online", handleOnline, { once: true });
}

function handleOnline(): void {
  void flushServerLogouts();
}
