/**
 * Auth Store — User session management.
 */

import { create } from "zustand";
import { migrateNativeSession } from "../api/sessionMigration";
import * as authApi from "../api/auth";
import * as profileApi from "../api/profile";
import { passwordErrorMessage } from "../utils/passwordError";
import {
  setTokens,
  clearTokens,
  getAccessToken,
  getFileToken,
  getRefreshToken,
  isTransientStatus,
  setAuthRejectedHandler,
} from "../api/client";
import { API_BASE_URL, SERVER_URL } from "../utils/constants";
import i18n, { changeLanguage, resolveLanguage, type Language, SUPPORTED_LANGUAGES } from "../i18n";
import { useE2EEStore } from "./e2eeStore";
import { usePreferencesStore } from "./preferencesStore";
import { useGuideStore } from "./guideStore";
import { useSpotlightStore } from "./spotlightStore";
import { useUIStore } from "./uiStore";
import { GUIDE_TAB_ID } from "../utils/guideScript";
import { useVoiceStore } from "./voiceStore";
import { endP2PCallForLogout } from "./shared/p2pCallControl";
import { useSettingsStore } from "./settingsStore";
import { useSessionStore } from "./sessionStore";
import { clearCachedPushToken, reassertPushTokens } from "../utils/pushToken";
import { resetMarkReadTracking } from "./shared/markReadTracking";
import { flushServerLogouts, queueServerLogout } from "./shared/pendingLogouts";
import { resetOutbox } from "./outboxStore";
import { retryPendingWipe, suspendConversationCache, wipeConversationCache } from "../cache/cacheSession";
import type { User, UserStatus, VoiceLeaveReason } from "../types";

const MANUAL_STATUS_KEY = "mqvi_manual_status";
/** Set on this device's first sign-in and kept through logout: the login screen greets accordingly. */
const SIGNED_IN_BEFORE_KEY = "mqvi_signed_in_before";

export function hasSignedInBefore(): boolean {
  return localStorage.getItem(SIGNED_IN_BEFORE_KEY) === "1";
}

/** A tour and the guide tab belong to the account that opened them, not the next one. */
function closeGuideSurfaces(): void {
  useSpotlightStore.getState().close();
  const ui = useUIStore.getState();
  for (const panel of Object.values(ui.panels)) {
    const tab = panel.tabs.find((tb) => tb.channelId === GUIDE_TAB_ID);
    if (tab) ui.closeTab(panel.id, tab.id);
  }
}

function rememberSignIn(): void {
  localStorage.setItem(SIGNED_IN_BEFORE_KEY, "1");
}

/** One failing step must not keep the rest of a sign-out from happening. */
function attempt(step: string, run: () => void): void {
  try {
    run();
  } catch (err) {
    console.error(`[authStore] sign-out: ${step} failed`, err);
  }
}

/** A call's screen goes with the session, and nothing else would stop the microphone it holds. */
function leaveCalls(reason: VoiceLeaveReason): void {
  attempt("call teardown", endP2PCallForLogout);
  attempt("voice teardown", () => {
    const voice = useVoiceStore.getState();
    if (!voice.currentVoiceChannelId) return;
    if (voice._onLeaveCallback) voice._onLeaveCallback(reason);
    else voice.leaveVoiceChannel();
  });
}

/** The device's side of every sign-out. The SPA does not reload, so what stays reaches the next account. */
function dropSession(): void {
  clearTokens();
  resetMarkReadTracking();
  // An unsent message left queued would go out under the next account.
  attempt("outbox reset", resetOutbox);
  // Not awaited: it never throws, and a wipe that fails is redone at the next launch.
  void wipeConversationCache();
}

function resetAccountStores(): void {
  // IndexedDB keys are preserved.
  useE2EEStore.getState().reset().catch((err) => {
    console.error("[authStore] sign-out: e2ee reset failed", err);
  });
  attempt("guide reset", () => {
    useGuideStore.getState().reset();
    closeGuideSurfaces();
  });
  attempt("settings reset", () => {
    useSettingsStore.getState().closeSettings();
    useSessionStore.getState().reset();
  });
}

/** One boot attempt at a time: the retry timer, the online event and the button can all fire it. */
let initializeInFlight: Promise<void> | null = null;

/** Apply user's DB language preference to i18n (takes priority over browser locale). */
function syncLanguageFromUser(user: User): void {
  if (user.language && user.language in SUPPORTED_LANGUAGES) {
    changeLanguage(user.language as Language);
    return;
  }

  // TEMPORARY — delete once no account has an empty language.
  //
  // Registration used to leave users.language as "", so the app ran on the browser locale
  // while the profile picker and every push notification still said English — and the
  // backend rejected every profile save, since "" is not a language it knows. A migration to
  // "en" would have flipped those users to English instead of fixing them, so each one adopts
  // what it is already showing, on next sign-in. Nothing writes "" any more, so this branch
  // stops firing on its own; drop it when the column has no empty values left.
  const detected = resolveLanguage(i18n.language);
  void profileApi.updateProfile({ language: detected });
  // The caller stores this object verbatim, so correct it here too — otherwise the session
  // runs with a language the server no longer has.
  user.language = detected;
}

/**
 * AccountDeletedInfo — populated when login is attempted on a soft-deleted account.
 * Frontend reads this to show the recovery modal.
 */
export type AccountDeletedInfo = {
  username: string;
  deletedAt: string;
  permanentDeleteAt: string;
  /** The password the user just typed in the login form, reused for restore. */
  password: string;
};

type AuthState = {
  user: User | null;
  isLoading: boolean;
  error: string | null;
  isInitialized: boolean;
  /** A session is stored but the server could not be reached to resume it. Not signed out. */
  isServerUnreachable: boolean;
  /**
   * False while the user shown came from the device cache and GET /users/me has not confirmed the
   * session yet. The next socket `ready` asks again.
   */
  isSessionConfirmed: boolean;
  accountDeleted: AccountDeletedInfo | null;

  // ─── Actions ───
  /** Cold start from the device cache: show the app for this cached user, confirm it afterwards. */
  openFromCache: (user: User) => void;
  register: (username: string, password: string, displayName?: string, email?: string) => Promise<boolean>;
  login: (username: string, password: string) => Promise<boolean>;
  /** Restore a soft-deleted account using captured username + password. Returns true on success. */
  restoreAccount: () => Promise<boolean>;
  /** Dismiss the account-deleted recovery prompt without restoring. */
  cancelAccountDeleted: () => void;
  /** Signs out of the app at once; the server is told as soon as it can be reached. */
  logout: () => Promise<void>;
  /**
   * Force-logout triggered when the refresh token is rejected server-side (401/403).
   * Local teardown only (tokens are already invalid, so no server logout / push
   * unregister) + routes to login by clearing user. Idempotent.
   */
  forceLogout: () => Promise<void>;
  initialize: (restore?: () => Promise<boolean>) => Promise<void>;
  /**
   * Sign out while the server is unreachable: local state goes now, the server-side logout is
   * queued and sent once it can be reached.
   */
  abandonSession: () => void;
  clearError: () => void;
  updateUser: (partial: Partial<User>) => void;
  replaceTokens: (access: string, refresh: string, file: string) => void;

  /**
   * User's manually selected presence. When set to "online", idle detection works normally.
   * When "dnd"/"idle"/"offline" (invisible), idle detection is disabled to preserve the choice.
   * Persisted in DB (pref_status column). localStorage is a local cache for UI before WS connects.
   * Authoritative value comes from server via ready event.
   */
  manualStatus: UserStatus;
  setManualStatus: (status: UserStatus) => void;
};

/**
 * Wires the API layer's auth-rejection signal (refresh 401/403) to a forced logout, so a token
 * revoked mid-session routes to login instead of a zombie logged-in UI whose every request 401s
 * (F5). Called at boot, before any authenticated request — not at module scope: a module-load
 * side effect would run during the authStore↔voiceStore circular import and break partial mocks.
 * Idempotent.
 */
function armAuthRejection(): void {
  setAuthRejectedHandler(() => {
    useAuthStore.getState().forceLogout().catch((err) => {
      console.error("[authStore] forceLogout failed", err);
    });
  });
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isLoading: false,
  error: null,
  isInitialized: false,
  isServerUnreachable: false,
  isSessionConfirmed: true,
  accountDeleted: null,
  manualStatus: (localStorage.getItem(MANUAL_STATUS_KEY) as UserStatus) || "online",

  register: async (username, password, displayName, email) => {
    set({ isLoading: true, error: null });

    const res = await authApi.register({
      username,
      password,
      display_name: displayName,
      email: email || undefined,
      // Whatever the sign-up screen was already in — the account should agree with it.
      language: resolveLanguage(i18n.language),
    });

    if (res.success && res.data) {
      setTokens(res.data.access_token, res.data.refresh_token, res.data.file_token);
      rememberSignIn();
      syncLanguageFromUser(res.data.user);
      set({ user: res.data.user, isSessionConfirmed: true, isLoading: false });
      usePreferencesStore.getState().fetchAndApply();
      return true;
    }

    set({ error: passwordErrorMessage(res, "auth:registerFailed"), isLoading: false });
    return false;
  },

  login: async (username, password) => {
    set({ isLoading: true, error: null, accountDeleted: null });

    const res = await authApi.login({ username, password });

    if (res.success && res.data) {
      setTokens(res.data.access_token, res.data.refresh_token, res.data.file_token);
      rememberSignIn();
      syncLanguageFromUser(res.data.user);
      set({ user: res.data.user, isSessionConfirmed: true, isLoading: false });
      // Fetch server-side preferences and apply to stores
      usePreferencesStore.getState().fetchAndApply();
      void flushServerLogouts();
      return true;
    }

    // Soft-deleted account: backend returns { success: false, error: "account_deleted",
    // data: { username, deleted_at, permanent_delete_at } } with HTTP 403.
    if (res.error === "account_deleted" && res.data) {
      const info = res.data as unknown as {
        username: string;
        deleted_at: string;
        permanent_delete_at: string;
      };
      set({
        accountDeleted: {
          username: info.username,
          deletedAt: info.deleted_at,
          permanentDeleteAt: info.permanent_delete_at,
          password,
        },
        isLoading: false,
        error: null,
      });
      return false;
    }

    set({ error: res.error ?? "Login failed", isLoading: false });
    return false;
  },

  restoreAccount: async () => {
    const info = get().accountDeleted;
    if (!info) return false;

    set({ isLoading: true, error: null });
    const res = await authApi.restoreAccount(info.username, info.password);

    if (res.success && res.data) {
      setTokens(res.data.access_token, res.data.refresh_token, res.data.file_token);
      rememberSignIn();
      syncLanguageFromUser(res.data.user);
      set({ user: res.data.user, isSessionConfirmed: true, isLoading: false, accountDeleted: null });
      usePreferencesStore.getState().fetchAndApply();
      return true;
    }

    set({ error: res.error ?? "Restore failed", isLoading: false });
    return false;
  },

  cancelAccountDeleted: () => set({ accountDeleted: null }),

  openFromCache: (user) => {
    // Before the app shows: its first requests can already meet a revoked session.
    armAuthRejection();
    set({ user, isInitialized: true, isServerUnreachable: false, isSessionConfirmed: false });
  },

  logout: async () => {
    const refreshToken = getRefreshToken();
    // First: CallKit may already have answered without a page.
    attempt("push cleanup", clearCachedPushToken);
    // Both still speak for the session, so they start before its tokens go.
    leaveCalls("signed_out");
    let lastSave: Promise<void> | undefined;
    attempt("preferences flush", () => {
      lastSave = usePreferencesStore.getState().reset();
    });

    // The screen goes before the server is asked: while the app stayed open for the answer, a
    // message could still be sent, and was lost with the session.
    dropSession();
    if (refreshToken) attempt("queueing the server logout", () => queueServerLogout(refreshToken));
    // Ending the session refuses its access token, so the last settings go first.
    void Promise.resolve(lastSave).then(flushServerLogouts);
    set({ user: null });
    resetAccountStores();
  },

  forceLogout: async () => {
    // The refresh token was rejected (401/403): the session is dead server-side, so nothing is sent.
    // A no-op once logged out, so parallel 401s that each trigger this can't double-tear-down.
    if (get().user === null) return;

    // Routing follows `user`, so the critical state is written before any step that can fail (F5).
    dropSession();
    set({ user: null });
    attempt("push cleanup", clearCachedPushToken);
    leaveCalls("session_expired");
    attempt("preferences reset", () => void usePreferencesStore.getState().reset());
    resetAccountStores();
  },

  /**
   * Restore session from stored token on app start. Three outcomes: signed in; rejected (tokens
   * cleared by the API layer → login); unreachable (network/5xx — tokens kept, `isServerUnreachable`
   * set, and the caller retries). Safe to call repeatedly; concurrent calls share one attempt.
   */
  initialize: async (restore) => {
    if (initializeInFlight) return initializeInFlight;
    initializeInFlight = (async () => {
      armAuthRejection();

      void flushServerLogouts();
      // Before anything can read the cache: a wipe an earlier sign-out could not finish.
      await retryPendingWipe();

      const migration = await migrateNativeSession();
      if (migration === "superseded") return;
      if (migration === "retry") {
        set({ isInitialized: true, isServerUnreachable: true });
        return;
      }
      // On an upgrade the outbox must be restored AFTER the server has proved
      // ownership, before /me can start the writers for this account.
      if (restore && !get().user) await restore();

      const token = getAccessToken();
      if (!token) {
        clearCachedPushToken();
        if (SERVER_URL) void window.electronAPI?.clearFileAuthToken();
        set({ isInitialized: true, isServerUnreachable: false });
        return;
      }
      const fileToken = getFileToken();
      if (fileToken) {
        void window.electronAPI?.setFileAuthToken(fileToken, API_BASE_URL);
      }

      const owner = get().user?.id;
      const res = await authApi.getMe();
      if (get().user?.id !== owner) return;
      if (res.success && res.data) {
        if (owner && owner !== res.data.id) {
          clearCachedPushToken();
          // Drop the old shell through the same synchronous sign-out boundary
          // before exposing the confirmed account. Never replay its outbox.
          suspendConversationCache();
          resetOutbox();
          useGuideStore.getState().reset();
          useSettingsStore.getState().closeSettings();
          set({ user: null });
        }
        rememberSignIn(); // an existing session from before this flag existed
        syncLanguageFromUser(res.data);
        set({ user: res.data, isInitialized: true, isServerUnreachable: false, isSessionConfirmed: true });
        usePreferencesStore.getState().fetchAndApply();
        return;
      }

      // The API layer clears tokens ONLY on a genuine 401/403 refresh rejection, so tokens still
      // present plus a transient status means the server, not the session, is the problem (F4):
      // keep everything and let the connecting screen retry. Opened from the cache, the app itself
      // stays up instead, offline with its connection banner, and the next socket `ready` asks again.
      if (getAccessToken() && getRefreshToken() && isTransientStatus(res.httpStatus)) {
        set({ isInitialized: true, isServerUnreachable: !get().user });
        return;
      }

      // Not resumable now. Only run the logged-out push-cache cleanup when the tokens are actually
      // gone (a real rejection); a non-auth failure keeps them for the next launch, as before.
      if (!getAccessToken()) {
        clearCachedPushToken();
      }
      // A rejected refresh already signed out through forceLogout, which wipes. Any other refusal
      // (a 403 from a proxy, a 404 mid-deploy) leaves the tokens in place: it is not a sign-out, and
      // a normal start would show the login and resume the session at the next launch. So the app
      // leaves the screen, but the device keeps the unsent messages and the cache — stop writing
      // first, so dropping the in-memory outbox does not delete their records.
      if (get().user && !get().isSessionConfirmed) {
        suspendConversationCache();
        resetOutbox();
        set({ user: null });
      }
      set({ isInitialized: true, isServerUnreachable: false });
    })();
    try {
      await initializeInFlight;
    } finally {
      initializeInFlight = null;
    }
  },

  abandonSession: () => {
    const refreshToken = getRefreshToken();
    dropSession();
    if (refreshToken) attempt("queueing the server logout", () => queueServerLogout(refreshToken));
    attempt("push cleanup", clearCachedPushToken);
    set({ user: null, isServerUnreachable: false });
    void flushServerLogouts();
  },

  clearError: () => set({ error: null }),

  updateUser: (partial) =>
    set((state) => ({
      user: state.user ? { ...state.user, ...partial } : null,
    })),

  replaceTokens: (access, refresh, file) => {
    setTokens(access, refresh, file);
    // A new session replaced this device's old one, and the push registration went with it.
    void reassertPushTokens();
  },

  setManualStatus: (status) => {
    localStorage.setItem(MANUAL_STATUS_KEY, status);
    set((state) => ({
      manualStatus: status,
      user: state.user ? { ...state.user, status } : null,
    }));
  },
}));
