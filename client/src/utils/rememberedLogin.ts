import { loginServer } from "./loginServer";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { isCapacitor, isElectron, SERVER_URL } from "./constants";
import { flushCredentialFailures, queueCredentialFailure } from "./credentialFailureReport";

export type Login = { username: string; password: string };
type Scope = { scope: string };
type RememberedLoginPlugin = {
  read(options: Scope): Promise<{ value?: string }>;
  save(options: Scope & { value: string }): Promise<void>;
  forget(options: Scope): Promise<void>;
};

const native = registerPlugin<RememberedLoginPlugin>("RememberedLogin");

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
