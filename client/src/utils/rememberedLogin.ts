import { getAccessToken } from "../api/client";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getCapacitorPlatform, isCapacitor, isElectron, SERVER_URL } from "./constants";
import { flushCredentialFailures, queueCredentialFailure } from "./credentialFailureReport";

type Login = { username: string; password: string };
type Scope = { scope: string };
type RememberedLoginPlugin = {
  read(options: Scope): Promise<{ value?: string }>;
  save(options: Scope & { value: string }): Promise<void>;
  forget(options: Scope): Promise<void>;
};

const native = registerPlugin<RememberedLoginPlugin>("RememberedLogin");

type PasswordChoice = ({ status: "selected" } & Login) | { status: "empty" | "cancelled" | "wrongServer" };
const passwords = registerPlugin<{
  choose(options: { server: string; automatic: boolean }): Promise<PasswordChoice>;
  dismissAutofill(options: { reason: "provider" | "saved" | "cancelled" }): Promise<void>;
  offerSave(options: Login & { server: string }): Promise<{ status: "saved" | "cancelled" }>;
}>("PasswordManager");

export function androidPasswordServer(): string | null {
  if (!isCapacitor() || getCapacitorPlatform() !== "android" || Capacitor.isLoggingEnabled) return null;
  return loginServer(SERVER_URL);
}

// A keyboard can insert an app-wide account id without going through the picker.
export function usernameForLogin(input: string): string | null {
  if (!isCapacitor() || getCapacitorPlatform() !== "android" || !input.includes("@")) return input;
  const server = androidPasswordServer();
  if (!server) return null;
  const name = input.slice(0, input.indexOf("@"));
  return /^[a-zA-Z0-9_]{3,32}$/.test(name) && input === androidAccount(name, server) ? name : null;
}

export function androidAccount(name: string, server: string): string {
  const url = new URL(server);
  return name + "@" + url.host + (url.pathname === "/" ? "" : url.pathname);
}

export async function choosePassword(automatic: boolean): Promise<PasswordChoice> {
  const server = androidPasswordServer();
  if (!server) throw new Error("Password manager unavailable");
  return passwords.choose({ server, automatic });
}

// The server increments tv on change and reset. This client-side hint is
// only for the save UI, never for authentication. A missing tv means zero.
function promptKey(server: string, username: string): string | null {
  try {
    const payload = getAccessToken()?.split(".")[1];
    if (!payload) return null;
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    const version = claims.tv ?? 0;
    if (typeof claims.user_id !== "string" || !claims.user_id ||
        typeof claims.username !== "string" || claims.username.toLowerCase() !== username.toLowerCase() ||
        !Number.isSafeInteger(version) || version < 0) return null;
    const revision = JSON.stringify([server, claims.user_id, username.toLowerCase(), version]);
    return "mqvi_password_prompt_" + bytesToHex(sha256(new TextEncoder().encode(revision)));
  } catch {
    return null;
  }
}

export async function finishAndroidLogin(login: Login, source: "provider" | "manual") {
  const server = androidPasswordServer();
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
    await passwords.dismissAutofill({ reason: source === "provider" ? "provider" : previous === "saved" ? "saved" : "cancelled" });
    if (source !== "provider") return;
    outcome = "saved";
  } else {
    const result = await passwords.offerSave({ server, ...login });
    outcome = result.status;
  }
  try {
    if (key) localStorage.setItem(key, outcome);
  } catch {
    // The provider already completed. Only suppression on the next login is affected.
  }
}

// A self-hosted installation can have a path prefix. Never share its credentials with
// another prefix, protocol or port, or remember credentials for an insecure connection.
export function loginServer(base: string): string | null {
  try {
    const url = new URL(base);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function canRememberLogin() {
  return !!loginServer(SERVER_URL) && (isElectron() || (isCapacitor() && !Capacitor.isLoggingEnabled));
}

function loginScope(): Scope {
  const server = loginServer(SERVER_URL);
  if (!server || !canRememberLogin()) throw new Error("Login storage unavailable");
  return { scope: bytesToHex(sha256(new TextEncoder().encode(server))) };
}

async function readLogin(): Promise<Login | null> {
  if (isElectron() && window.electronAPI) {
    const { credentials, failure } = await window.electronAPI.loadCredentials(loginScope().scope);
    if (failure) {
      queueCredentialFailure("load", failure);
      if (!credentials) throw new Error("Login storage unavailable");
    }
    return credentials;
  }
  const { value } = await native.read(loginScope());
  if (value === undefined) return null;
  const login: unknown = JSON.parse(value);
  if (login && typeof login === "object" &&
      "username" in login && typeof login.username === "string" &&
      "password" in login && typeof login.password === "string") {
    return { username: login.username, password: login.password };
  }
  throw new Error("Invalid saved login");
}

// Called only after a confirmed sign-in. OS autofill and the app's own copy are independent.
export type RememberIntent = "keep" | "save" | "forget";

async function writeLogin(login: Login, intent: RememberIntent) {
  if (!canRememberLogin()) return;
  if (intent === "keep") {
    if (isElectron()) void flushCredentialFailures();
    return;
  }
  if (isElectron() && window.electronAPI) {
    if (intent === "save") {
      const saved = await window.electronAPI.saveCredentials(login.username, login.password, loginScope().scope);
      if (!saved.ok) {
        queueCredentialFailure("save", saved.failure);
        void flushCredentialFailures();
        throw new Error("Login storage unavailable");
      }
    } else {
      await window.electronAPI.clearCredentials(loginScope().scope);
    }
    void flushCredentialFailures();
    return;
  }

  const scope = loginScope();
  if (intent === "save") await native.save({ ...scope, value: JSON.stringify(login) });
  else await native.forget(scope);
}

// Serialize the whole read/compare/write with sign-in and logout reads.
let pending = Promise.resolve();
function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = pending.then(action);
  pending = result.then(() => {}, () => {});
  return result;
}

export function loadRememberedLogin() {
  return serialize(readLogin);
}

export function finishLogin(login: Login, intent: RememberIntent = "save") {
  return serialize(() => writeLogin(login, intent));
}

// A reset link proves the account only through the successful server response.
// Older servers omit username. Never infer it from the current device owner.
export function reconcileRememberedPassword(username?: string, newPassword?: string) {
  return serialize(async () => {
    if (!canRememberLogin() || !username) return;
    const stored = await readLogin();
    if (!stored || stored.username.toLowerCase() !== username.toLowerCase()) return;
    if (newPassword === undefined) await writeLogin(stored, "forget");
    else await writeLogin({ username: stored.username, password: newPassword }, "save");
  });
}
