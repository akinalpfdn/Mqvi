import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { API_BASE_URL, SERVER_URL } from "../utils/constants";
import { loginServer } from "../utils/loginServer";
import { sessionClaims } from "../utils/sessionClaims";
import { isTransientStatus, requestRefresh, SESSION_KEY, setTokens } from "./client";

type Migration = "continue" | "retry" | "superseded";

// Match server/services/session_proof.go. Neither the raw token nor its
// reusable hash may leave the device until the selected endpoint proves ownership.
function challenge(server: string, token: string) {
  const match = /^(?:([a-f0-9]{16})\.)?[a-f0-9]{64}$/.exec(token);
  if (!match) return null;
  const sid = match[1] ?? "";
  const user = sid ? "" : sessionClaims(localStorage.getItem("access_token"))?.user_id;
  if (user === undefined || user.length > 64 || /[\r\n]/.test(user)) return null;
  const nonce = bytesToHex(randomBytes(32));
  const encode = new TextEncoder();
  const key = sha256(encode.encode(token));
  const message = ["mqvi-session-v1", server, sid, user, nonce].join("\n");
  const mac = (role: string) => bytesToHex(hmac(sha256, key, encode.encode(role + "\n" + message)));
  return { body: { sid, user_id: user, nonce, proof: mac("client") }, expected: mac("server") };
}

// Called under the boot lock. On failure leave the old keys alone so a
// different connection or a later retry can still resume the original session.
export async function migrateNativeSession(): Promise<Migration> {
  if (!SERVER_URL || localStorage.getItem(SESSION_KEY) !== null) return "continue";
  const token = localStorage.getItem("refresh_token");
  const server = loginServer(SERVER_URL)?.replace(/\/$/, "");
  if (!token || !server || server !== SERVER_URL) return "continue";
  const current = () => server === SERVER_URL && localStorage.getItem(SESSION_KEY) === null &&
    localStorage.getItem("refresh_token") === token;
  try {
    const check = challenge(server, token);
    if (!check) return "continue";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/session-proof`, {
        method: "POST", credentials: "omit", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(check.body),
      });
      if (!current()) return "superseded";
      if (!res.ok) return isTransientStatus(res.status) ? "retry" : "continue";
      const result = await res.json();
      if (!current()) return "superseded";
      if (result?.success !== true || result.data?.proof !== check.expected) return "continue";

      // The three old writes could have been interrupted. Only reuse the
      // proven refresh token, never the old bearer or file token.
      const rotated = await requestRefresh(token, controller.signal);
      if (!current()) return "superseded";
      if (!rotated.ok) return isTransientStatus(rotated.status) ? "retry" : "continue";
      const { success, data } = await rotated.json();
      if (!current()) return "superseded";
      if (!success || ![data?.access_token, data?.refresh_token, data?.file_token]
        .every((v) => typeof v === "string" && v.length)) return "retry";
      setTokens(data.access_token, data.refresh_token, data.file_token);
      return "continue";
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return current() ? "retry" : "superseded";
  }
}
