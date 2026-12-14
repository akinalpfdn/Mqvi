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
  const url = new URL(server);
  const name = input.slice(0, input.indexOf("@"));
  const account = name + "@" + url.host + (url.pathname === "/" ? "" : url.pathname);
  return /^[a-zA-Z0-9_]{3,32}$/.test(name) && input === account ? name : null;
}

// Persist only the outcome of a prompt. The key includes the server and account,
// never the password or a password fingerprint. This is independent of Remember me.
function promptKey(server: string, username: string) {
  const identity = JSON.stringify([server, username.trim().toLowerCase()]);
  return "mqvi_password_prompt_" + bytesToHex(sha256(new TextEncoder().encode(identity)));
}

function markPrompt(key: string, outcome: "saved" | "cancelled") {
  try {
    localStorage.setItem(key, outcome);
  } catch {
    // Private browsing or full storage may cause a later offer to be repeated.
  }
}

export async function choosePassword(automatic: boolean): Promise<PasswordChoice> {
  const server = androidPasswordServer();
  if (!server) throw new Error("Password manager unavailable");
  const choice = await passwords.choose({ server, automatic });
  if (choice.status === "selected") markPrompt(promptKey(server, choice.username), "saved");
  return choice;
}

export async function offerPasswordSave(login: Login, changedProviderPassword: boolean): Promise<void> {
  const server = androidPasswordServer();
  if (!server) return;
  const key = promptKey(server, login.username);
  try {
    const previous = localStorage.getItem(key);
    if (!changedProviderPassword && (previous === "saved" || previous === "cancelled")) return;
  } catch {
    // A missing preference should not block the password manager.
  }
  const { status } = await passwords.offerSave({ server, ...login });
  markPrompt(key, status);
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
  return isElectron() || (isCapacitor() && !!loginServer(SERVER_URL) && !Capacitor.isLoggingEnabled);
}

function mobileScope(): Scope {
  const server = loginServer(SERVER_URL);
  if (!server || !isCapacitor() || Capacitor.isLoggingEnabled) throw new Error("Login storage unavailable");
  return { scope: bytesToHex(sha256(new TextEncoder().encode(server))) };
}

export async function loadRememberedLogin(): Promise<Login | null> {
  if (isElectron() && window.electronAPI) {
    const { credentials, failure } = await window.electronAPI.loadCredentials();
    if (failure) queueCredentialFailure("load", failure);
    return credentials;
  }
  const { value } = await native.read(mobileScope());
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
export async function finishLogin(login: Login | null) {
  if (!canRememberLogin()) return;
  if (isElectron() && window.electronAPI) {
    if (login) {
      const saved = await window.electronAPI.saveCredentials(login.username, login.password);
      if (!saved.ok) queueCredentialFailure("save", saved.failure);
    } else {
      await window.electronAPI.clearCredentials();
    }
    void flushCredentialFailures();
    return;
  }

  const scope = mobileScope();
  if (login) await native.save({ ...scope, value: JSON.stringify(login) });
  else await native.forget(scope);
}
