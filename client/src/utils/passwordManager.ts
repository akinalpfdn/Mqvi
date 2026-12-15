import { loginServer } from "./loginServer";
import { getAccessToken } from "../api/client";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getCapacitorPlatform, isCapacitor, MQVI_ORIGIN, SERVER_URL } from "./constants";
import { sessionClaims } from "./sessionClaims";
import type { Login } from "./rememberedLogin";

type PasswordChoice = ({ status: "selected" } & Login) | { status: "empty" | "cancelled" | "wrongServer" };
const passwords = registerPlugin<{
  choose(options: { server: string; automatic: boolean }): Promise<PasswordChoice>;
  dismissAutofill(options: { reason: "provider" | "saved" | "cancelled" }): Promise<void>;
  offerSave(options: Login & { server: string }): Promise<{ status: "saved" | "cancelled" | "system" }>;
}>("PasswordManager");

export function passwordManagerServer(): string | null {
  if (!isCapacitor() || Capacitor.isLoggingEnabled) return null;
  const server = loginServer(SERVER_URL);
  if (getCapacitorPlatform() === "android") return server;
  // The iOS target has exactly one webcredentials association.
  return getCapacitorPlatform() === "ios" && server === MQVI_ORIGIN + "/" ? server : null;
}

// A keyboard can insert an app-wide account id without going through the picker.
export function usernameForLogin(input: string): string | null {
  if (!isCapacitor() || getCapacitorPlatform() !== "android" || !input.includes("@")) return input;
  const server = passwordManagerServer();
  if (!server) return null;
  const name = input.slice(0, input.indexOf("@"));
  return /^[a-zA-Z0-9_]{3,32}$/.test(name) && input === androidAccount(name, server) ? name : null;
}

export function androidAccount(name: string, server: string): string {
  const url = new URL(server);
  return name + "@" + url.host + (url.pathname === "/" ? "" : url.pathname);
}

export async function choosePassword(automatic: boolean): Promise<PasswordChoice> {
  const server = passwordManagerServer();
  if (!server || (automatic && getCapacitorPlatform() !== "android")) return { status: "cancelled" };
  return passwords.choose({ server, automatic });
}

// The server increments tv on change and reset. This client-side hint is
// only for the save UI, never for authentication. A missing tv means zero.
function promptKey(server: string, username: string): string | null {
  const claims = sessionClaims(getAccessToken());
  if (!claims || typeof claims.username !== "string" ||
      claims.username.toLowerCase() !== username.toLowerCase()) return null;
  const version = claims.tv ?? 0;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) return null;
  const revision = JSON.stringify([server, claims.user_id, username.toLowerCase(), version]);
  return "mqvi_password_prompt_" + bytesToHex(sha256(new TextEncoder().encode(revision)));
}

export async function finishPasswordLogin(login: Login, source: "provider" | "manual") {
  const server = passwordManagerServer();
  if (!server) return;
  const key = promptKey(server, login.username);
  let previous: string | null = null;
  try {
    if (key) previous = localStorage.getItem(key);
  } catch {
    // Storage can be unavailable. A repeat offer is preferable to losing an update.
  }
  let outcome: "saved" | "cancelled";
  if (source === "provider" || previous === "saved" || previous === "cancelled") {
    if (getCapacitorPlatform() === "android") {
      const reason = source === "provider" ? "provider" : previous === "saved" ? "saved" : "cancelled";
      await passwords.dismissAutofill({ reason });
    }
    if (source !== "provider") return;
    outcome = "saved";
  } else {
    const result = await passwords.offerSave({ server, ...login });
    if (result.status === "system") return;
    outcome = result.status;
  }
  try {
    if (key) localStorage.setItem(key, outcome);
  } catch {
    // The provider already completed. Only suppression on the next login is affected.
  }
}
