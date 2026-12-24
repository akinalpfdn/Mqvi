/**
 * Preferences Store — server-side user preferences sync.
 *
 * Central store that fetches preferences from server on login and
 * debounces PATCH calls when settings change. Other stores (settings,
 * sidebar, voice) call `set()` to persist their state server-side.
 *
 * Preferences are a flat key-value object at the top level:
 * {
 *   theme: "midnight",
 *   sidebar_sections: { friends: true, dms: false },
 *   voice_settings: { noiseReduction: true, ... },
 * }
 */

import { create } from "zustand";
import type { CustomTheme } from "../styles/themes";
import * as preferencesApi from "../api/preferences";

type PreferencesData = Record<string, unknown>;

type PreferencesState = {
  /** Server-synced preferences data */
  data: PreferencesData;
  /** Whether initial fetch has completed */
  isLoaded: boolean;

  /** Fetch preferences from server and apply to dependent stores */
  fetchAndApply: () => Promise<void>;
  /** Set one or more preference keys and sync to server (debounced) */
  set: (partial: PreferencesData) => void;
  /** Explicit saves wait for acknowledgement before changing the displayed palette. */
  saveCustomTheme: (custom: CustomTheme) => Promise<boolean>;
  /** Get a preference value by key */
  get: <T = unknown>(key: string) => T | undefined;
  /** Reset store on logout. Resolves once the last unsent changes were answered or given up. */
  reset: () => Promise<void>;
};

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
const DEBOUNCE_MS = 1000;

/** Pending patch buffer — accumulates changes during debounce window */
let pendingPatch: PreferencesData = {};
let session = 0;
let themeRevision = 0;
let syncingTheme = false;
let writing: Promise<boolean> | undefined;
const queuedAutosaves = new Set<PreferencesData>();
const WRITE_TIMEOUT_MS = 10_000;

// Abort the request and release the queue even if a shared token refresh is still pending.
async function sendPatch(patch: PreferencesData): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
      controller.abort();
    }, WRITE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      preferencesApi.updatePreferences(patch, controller.signal).then((res) => res.success),
      timeout,
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Serialize partial updates. Keep unsent autosaves available for the logout flush.
function write(patch: PreferencesData, automatic: boolean): Promise<boolean> {
  const owner = session;
  const revision = themeRevision;
  if (automatic) queuedAutosaves.add(patch);
  const send = async () => {
    queuedAutosaves.delete(patch);
    if (owner !== session) return false;
    const saved = await sendPatch(patch);
    if (automatic && "theme" in patch && revision === themeRevision) syncingTheme = false;
    return owner === session && saved;
  };
  const request = writing ? writing.then(send) : send();
  writing = request;
  void request.then(() => {
    if (writing !== request) return;
    writing = undefined;
    if (!debounceTimer) flushPending();
  });
  return request;
}

function flushPending(beforeSave = false) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  // Coalesce background changes while busy. An explicit save freezes the preceding batch.
  if (writing && !beforeSave) return;
  const patch = pendingPatch;
  pendingPatch = {};
  if (Object.keys(patch).length) void write(patch, true);
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  data: {},
  isLoaded: false,

  fetchAndApply: async () => {
    const owner = session;
    // A read started before acknowledgement may already contain the old palette.
    const revision = syncingTheme ? null : themeRevision;
    try {
      const res = await preferencesApi.getPreferences();
      if (owner !== session) return;
      if (!res.success) {
        set({ isLoaded: true });
        return;
      }
      // res.data is UserPreferencesResponse { user_id, data, updated_at }
      // The actual preferences blob is nested inside .data
      const prefs = res.data?.data;
      const data = (prefs && typeof prefs === "object" ? prefs : {}) as PreferencesData;
      if (revision !== themeRevision) {
        const current = get().data;
        data.theme = current.theme;
        data.custom_theme = current.custom_theme;
      }
      set({ data, isLoaded: true });

      // Apply to dependent stores (lazy imports to avoid circular deps)
      const { useSettingsStore } = await import("./settingsStore");
      const { useSidebarStore } = await import("./sidebarStore");
      const { useVoiceStore } = await import("./voiceStore");

      if (owner !== session) return;

      if (revision === themeRevision) {
        useSettingsStore.getState().applyFromServer(data.theme, data.custom_theme);
      }

      // Sidebar sections + expanded state
      if (data.sidebar_sections && typeof data.sidebar_sections === "object") {
        const expanded = typeof data.sidebar_expanded === "boolean"
          ? data.sidebar_expanded
          : undefined;
        useSidebarStore.getState().applyFromServer(
          data.sidebar_sections as Record<string, boolean>,
          expanded,
        );
      }

      // Voice settings
      if (data.voice_settings && typeof data.voice_settings === "object") {
        useVoiceStore.getState().applyFromServer(
          data.voice_settings as Record<string, unknown>,
        );
      }
    } catch {
      if (owner !== session) return;
      set({ isLoaded: true });
    }
  },

  set: (partial) => {
    if ("theme" in partial) {
      themeRevision++;
      syncingTheme = true;
    }
    // 1. Immediately update local state
    set((state) => ({
      data: { ...state.data, ...partial },
    }));

    // 2. Accumulate into pending patch
    Object.assign(pendingPatch, partial);

    // 3. Debounce the server call
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushPending, DEBOUNCE_MS);
  },

  saveCustomTheme: async (custom) => {
    flushPending(true);
    const revision = ++themeRevision;
    syncingTheme = true;
    const patch = { theme: "custom", custom_theme: custom };
    const saved = await write(patch, false);
    if (revision !== themeRevision) return false;
    syncingTheme = false;
    if (!saved) return false;
    themeRevision++;
    set((state) => ({ data: { ...state.data, ...patch } }));
    return true;
  },

  get: <T = unknown>(key: string): T | undefined => {
    return get().data[key] as T | undefined;
  },

  reset: () => {
    session++;
    themeRevision++;
    const onItsWay = writing;
    writing = undefined;
    syncingTheme = false;
    // Flush only unsent automatic changes, newest value per key, before credentials change.
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    const patch = Object.assign({}, ...queuedAutosaves, pendingPatch);
    queuedAutosaves.clear();
    pendingPatch = {};
    const unsent = Object.keys(patch).length ? sendPatch(patch) : undefined;
    set({ data: {}, isLoaded: false });
    return Promise.all([onItsWay, unsent]).then(() => {});
  },
}));
