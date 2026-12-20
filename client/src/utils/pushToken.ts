/**
 * Push token registration, per server: retried, recorded against the server it reached, and
 * re-asserted later, since one failed request used to leave a server unable to reach the device.
 */

import { syncGroupRingNames } from "../native/groupRingNames";
import { reportMedia } from "../errorReporting";
import { P2PCall } from "../native/callNotifications";
import { getAccessToken } from "../api/client";
import { sessionClaims } from "./sessionClaims";
import { registerPushToken, unregisterPushToken } from "../api/push";
import { getCapacitorPlatform, SERVER_URL } from "./constants";

const PUSH_TOKEN_KEY = "mqvi_push_token";
const VOIP_TOKEN_KEY = "mqvi_voip_token";
/** What we last got the server to accept, per token type. */
const REGISTERED_KEY = "mqvi_push_registered";

const ATTEMPTS = 3;
const BACKOFF_MS = 2_000;
/** A confirmed registration is taken on trust for this long, then asserted again. */
const REASSERT_MS = 30 * 60 * 1000;

type TokenType = "fcm" | "apns" | "apns_voip";
// A late registration result must not recreate a native answer capability after logout.
let registrationEpoch = 0;
let voipEpoch = 0;
let verifiedVoip: string | null = null;
let signingOut: string | null = null;

async function bindRing(server?: string, registration?: string) {
  if (["android", "ios"].includes(getCapacitorPlatform())) {
    const account = server ? sessionClaims(getAccessToken())?.user_id : null;
    await P2PCall.bindRing({ server, registration, ...(account && { account }) }).catch(() => {
      if (server && registration) reportMedia(getCapacitorPlatform() === "ios" ? "callkit.voip.bind_failed" : "voice.push.bind_failed");
    });
    if (account && registration) syncGroupRingNames();
  }
}

type Registration = { groupCalls?: boolean; groupDMs?: boolean; registration?: string; server: string; owner: string; token: string; at: number };

function registrationOwner() {
  const claims = sessionClaims(getAccessToken());
  if (!claims) return null;
  return typeof claims.sid === "string" && claims.sid
    ? JSON.stringify([claims.user_id, claims.sid]) : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readRegistrations(): Record<string, Registration> {
  try {
    const raw = localStorage.getItem(REGISTERED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, Registration>) : {};
  } catch {
    return {};
  }
}

function writeRegistration(type: TokenType, entry: Registration | null): void {
  const all = readRegistrations();
  if (entry) all[type] = entry;
  else delete all[type];
  try {
    localStorage.setItem(REGISTERED_KEY, JSON.stringify(all));
  } catch {
    // A full or disabled store only costs us the shortcut below; the token still registers.
  }
}

/** True when this exact token is already registered with this server and recently enough. */
function alreadyRegistered(type: TokenType, token: string, owner: string): boolean {
  const entry = readRegistrations()[type];
  return (
    !!entry &&
    entry.token === token && entry.owner === owner &&
    entry.server === SERVER_URL && (type === "apns" || entry.groupCalls === true) && (type === "apns_voip" || entry.groupDMs === true) &&
    Date.now() - entry.at < REASSERT_MS
  );
}

// Finish the old owner's write before reassigning the same device token.
// An expired retry must never register the previous token on a new login.
const registrations = new Map<TokenType, Promise<void>>();
async function syncToken(type: TokenType, token: string, platform: "ios" | "android"): Promise<void> {
  const server = SERVER_URL;
  const owner = registrationOwner();
  const callPush = type === "apns_voip" || platform === "android";
  const key = type === "apns_voip" ? VOIP_TOKEN_KEY : PUSH_TOKEN_KEY;
  const epoch = registrationEpoch;
  const voip = voipEpoch;
  const current = () => epoch === registrationEpoch && (!owner || owner !== signingOut) &&
    (type !== "apns_voip" || voip === voipEpoch) &&
    server === SERVER_URL && registrationOwner() === owner && localStorage.getItem(key) === token;
  const register = async () => {
    if (!current() || !getAccessToken()) return;
    // A previous process may have registered before APNs invalidated its row.
    // Reconfirm once per launch, then coalesce the snapshot and token event.
    if (owner && (type !== "apns_voip" || verifiedVoip === token) && alreadyRegistered(type, token, owner)) {
      const id = readRegistrations()[type]?.registration;
      if (!callPush) return;
      if (id) return bindRing(server, id);
    }
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      if (!current()) return;
      const res = await registerPushToken({ token, platform, token_type: type }, current);
      if (!current()) return;
      if (res.success) {
        const registration = res.data?.id;
        if (type === "apns_voip") verifiedVoip = token;
        if (owner) writeRegistration(type, { server, owner, token, at: Date.now(), registration, groupCalls: callPush, groupDMs: type !== "apns_voip" });
        if (callPush && registration) await bindRing(server, registration);
        return;
      }
      if (attempt < ATTEMPTS) await sleep(BACKOFF_MS * attempt);
    }
    reportMedia(type === "apns_voip" ? "callkit.voip.retries_exhausted" : "voice.push.registration_failed");
    writeRegistration(type, null);
    console.error(`[push] ${type} token registration failed after ${ATTEMPTS} attempts`);
  };
  const previous = registrations.get(type);
  const task = previous ? previous.then(register, register) : register();
  registrations.set(type, task);
  try {
    await task;
  } finally {
    if (registrations.get(type) === task) registrations.delete(type);
  }
}

/** Caches the message push token locally and registers it with the backend. Android
 * gets an FCM token; iOS gets a raw APNs device token (no Firebase on iOS) delivered as
 * a direct APNs alert — so the token_type must match the platform. */
export async function syncPushToken(value: string): Promise<void> {
  const platform = getCapacitorPlatform();
  if (platform !== "android" && platform !== "ios") return;
  localStorage.setItem(PUSH_TOKEN_KEY, value);
  await syncToken(platform === "ios" ? "apns" : "fcm", value, platform);
}

/** Calls reach iOS through this token alone; message pushes use the other one. */
export async function syncVoipToken(token: string): Promise<void> {
  if (!token) {
    // Only a PushKit invalidation event passes an empty token here.
    voipEpoch++;
    verifiedVoip = null;
    localStorage.removeItem(VOIP_TOKEN_KEY);
    writeRegistration("apns_voip", null);
    return;
  }
  localStorage.setItem(VOIP_TOKEN_KEY, token);
  await syncToken("apns_voip", token, "ios");
}

/** Removes this device's push tokens (FCM + VoIP) from the backend. Called on logout. */
export async function unregisterCurrentPushToken(): Promise<void> {
  signingOut = registrationOwner();
  registrationEpoch++;
  const released = bindRing();
  const fcm = localStorage.getItem(PUSH_TOKEN_KEY);
  const voip = localStorage.getItem(VOIP_TOKEN_KEY);
  try {
    await released;
    if (fcm) await unregisterPushToken(fcm);
    if (voip) await unregisterPushToken(voip);
  } finally {
    localStorage.removeItem(PUSH_TOKEN_KEY);
    localStorage.removeItem(VOIP_TOKEN_KEY);
    localStorage.removeItem(REGISTERED_KEY);
  }
}

/**
 * Registers this device's push tokens again even if the cache says they are current. A push token
 * belongs to the session that registered it and dies with it, so after anything that replaces this
 * device's session in place (a password change) the old registration is gone server-side.
 */
export async function reassertPushTokens(): Promise<void> {
  localStorage.removeItem(REGISTERED_KEY);
  const fcm = localStorage.getItem(PUSH_TOKEN_KEY);
  const voip = localStorage.getItem(VOIP_TOKEN_KEY);
  await Promise.all([fcm && syncPushToken(fcm), voip && syncVoipToken(voip)]);
}

/**
 * Clears only the local token caches (no server call). Used when a session restore
 * fails: the access token is already invalid so we can't unregister server-side.
 * The server row goes with the session it was registered under (push_tokens.session_id
 * ON DELETE CASCADE).
 */
export function clearCachedPushToken(): void {
  registrationEpoch++;
  void bindRing();
  localStorage.removeItem(PUSH_TOKEN_KEY);
  localStorage.removeItem(VOIP_TOKEN_KEY);
  localStorage.removeItem(REGISTERED_KEY);
}
