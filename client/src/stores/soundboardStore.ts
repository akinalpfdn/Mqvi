/**
 * Soundboard store — manages soundboard sounds per server.
 * Volume and muted state persisted to localStorage.
 */

import { create } from "zustand";
import type { SoundboardSound, SoundboardPlayEvent, MutationResult } from "../types";
import * as soundboardApi from "../api/soundboard";
import type { UploadOptions } from "../api/client";
import { useVoiceStore, type VoiceStore } from "./voiceStore";
import { useP2PCallStore, type P2PCallStore } from "./p2pCallStore";
import { INSTANCE_ID } from "../utils/deviceId";
import { SERVER_URL } from "../utils/constants";

export function activeSoundCall(state: Pick<P2PCallStore, "activeCall">): string | null {
  return state.activeCall?.status === "active" ? state.activeCall.id : null;
}

function roomDeafened(voice: VoiceStore): boolean {
  return voice.isDeafened || (!!voice.currentVoiceChannelId && voice.isServerDeafened);
}

let catalogRequest = 0;
const EMPTY: SoundboardSound[] = [];
const STORAGE_KEY = "mqvi_soundboard_settings";

function loadSettings(): { volume: number; muted: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        volume: typeof parsed.volume === "number" ? parsed.volume : 0.5,
        muted: typeof parsed.muted === "boolean" ? parsed.muted : false,
      };
    }
  } catch { /* ignore */ }
  return { volume: 0.5, muted: false };
}

function saveSettings(volume: number, muted: boolean) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ volume, muted }));
}

const initial = loadSettings();

// The currently-playing soundboard audio, kept at module scope (not store state)
// so it can be stopped imperatively. Without a handle there is no way to stop a
// sound — a long/spammed clip would play to the end, unstoppable.
let currentAudio: HTMLAudioElement | null = null;
// Monotonic play token — identifies the latest play so a previous play's
// timeout/ended can't clear a newer play's "now playing" indicator.
let playSeq = 0;
function stopCurrentAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = "";
    currentAudio = null;
  }
}

type SoundboardState = {
  sounds: SoundboardSound[];
  isLoading: boolean;
  loadFailed: boolean;
  /** The button the panel is open at (the sidebar's or a voice room's); null when closed. */
  panelAnchor: string | null;
  playingSound: { soundId: string; userId: string; username: string } | null;
  volume: number;
  muted: boolean;

  fetchSounds: () => Promise<void>;
  playSound: (soundId: string, callId: string | null) => Promise<"playFailed" | "rateLimited" | void>;
  /** Same anchor closes the panel; another anchor moves it there. */
  togglePanel: (anchor: string) => void;
  closePanel: () => void;
  setVolume: (v: number) => void;
  toggleMuted: () => void;
  stopPlayback: () => void;

  // ─── Mutations ───
  // The list updates on the acting client instead of waiting for the soundboard_sound_* echo.
  // Both apply through the handler the echo uses, so the two paths cannot drift.
  createSound: (
    serverId: string,
    file: File,
    name: string,
    durationMs: number,
    emoji?: string,
    upload?: UploadOptions
  ) => Promise<MutationResult>;
  deleteSound: (serverId: string, soundId: string) => Promise<boolean>;

  handleSoundCreate: (sound: SoundboardSound) => void;
  handleSoundUpdate: (sound: SoundboardSound) => void;
  handleSoundDelete: (data: { id: string; server_id: string }) => void;
  handleSoundPlay: (data: SoundboardPlayEvent) => void;

  clearForServerSwitch: () => void;
};

export const useSoundboardStore = create<SoundboardState>((set, get) => ({
  sounds: EMPTY,
  isLoading: false,
  loadFailed: false,
  panelAnchor: null,
  playingSound: null,
  volume: initial.volume,
  muted: initial.muted,

  // Every server the user is in, not just the one on screen: you are routinely in a voice
  // channel of one server while looking at another, and the sound you want is in a third.
  fetchSounds: async () => {
    const request = ++catalogRequest;
    set({ isLoading: true, loadFailed: false });
    const res = await soundboardApi.getAllSounds();
    if (request !== catalogRequest) return;
    if (res.success && res.data) {
      set({ sounds: res.data, isLoading: false });
    } else {
      set({ isLoading: false, loadFailed: true });
    }
  },

  // Bind the click to the displayed call. A delayed click must not
  // fall back to a channel or a replacement call.
  playSound: async (soundId, callId) => {
    const sound = get().sounds.find((s) => s.id === soundId);
    if (!sound || callId !== activeSoundCall(useP2PCallStore.getState())) return;
    if (callId ? !sound.can_use_in_call : !useVoiceStore.getState().currentVoiceChannelId) return;
    const res = callId
      ? await soundboardApi.playCallSound(sound.server_id, soundId, callId, INSTANCE_ID)
      : await soundboardApi.playSound(sound.server_id, soundId);
    if (res.success || callId !== activeSoundCall(useP2PCallStore.getState())) return;
    if (callId && res.httpStatus === 403) void get().fetchSounds();
    return res.httpStatus === 429 ? "rateLimited" : "playFailed";
  },

  togglePanel: (anchor) => set((s) => ({ panelAnchor: s.panelAnchor === anchor ? null : anchor })),

  closePanel: () => set({ panelAnchor: null }),

  stopPlayback: () => {
    stopCurrentAudio();
    set({ playingSound: null });
  },

  setVolume: (v) => {
    set({ volume: v });
    if (currentAudio) currentAudio.volume = v; // apply live to the playing clip
    saveSettings(v, get().muted);
  },

  toggleMuted: () => {
    const next = !get().muted;
    set({ muted: next });
    if (currentAudio) currentAudio.volume = next ? 0 : get().volume; // live mute/unmute
    saveSettings(get().volume, next);
  },

  // These three used to drop anything that was not the server on screen, back when the panel
  // only held that server's sounds. It now holds every server the user is in, and the events
  // only reach members of the server they came from — so the sound belongs in the list no
  // matter which server the user happens to be looking at.
  // ─── Mutations ───

  createSound: async (serverId, file, name, durationMs, emoji, upload) => {
    const res = await soundboardApi.createSound(serverId, file, name, durationMs, emoji, upload);
    if (!res.success || !res.data) return { ok: false, error: res.error };

    get().handleSoundCreate(res.data);
    return { ok: true };
  },

  deleteSound: async (serverId, soundId) => {
    const res = await soundboardApi.deleteSound(serverId, soundId);
    if (!res.success) return false;

    get().handleSoundDelete({ id: soundId, server_id: serverId });
    return true;
  },

  handleSoundCreate: (created) => {
    // Server-wide mutation events cannot carry the viewer's permission.
    const source = get().sounds.find((s) => s.server_id === created.server_id);
    const sound = source?.can_use_in_call ? { ...created, can_use_in_call: true } : created;
    set((s) => {
      // The uploader applies this itself and the echo replays it moments later; appending blindly
      // would list the sound twice. Replace, so a re-sent event also refreshes it.
      if (s.sounds.some((existing) => existing.id === sound.id)) {
        return {
          sounds: s.sounds.map((existing) => (existing.id === sound.id ? sound : existing)),
        };
      }
      return { sounds: [...s.sounds, sound] };
    });
  },

  handleSoundUpdate: (sound) => {
    set((s) => ({
      sounds: s.sounds.map((existing) =>
        existing.id === sound.id ? { ...existing, ...sound } : existing
      ),
    }));
  },

  handleSoundDelete: (data) => {
    set((s) => ({
      sounds: s.sounds.filter((sound) => sound.id !== data.id),
    }));
  },

  handleSoundPlay: (data) => {
    const call = useP2PCallStore.getState();
    const voice = useVoiceStore.getState();
    const callId = activeSoundCall(call);
    if (callId) {
      if (data.call_id !== callId || data.channel_id !== undefined) return;
    } else if (data.call_id !== undefined || !data.channel_id || voice.currentVoiceChannelId !== data.channel_id) {
      return;
    }
    const nativeCall = callId && voice.voiceTarget?.kind !== "call";
    if (nativeCall ? call.isDeafened : roomDeafened(voice)) return;

    // Single active sound: stop any previous clip first, so spam can't stack
    // overlapping (unstoppable) audio and the latest is always the one playing.
    stopCurrentAudio();
    const seq = ++playSeq;

    set({
      playingSound: {
        soundId: data.sound_id,
        userId: data.user_id,
        username: data.username,
      },
    });

    const { muted, volume } = get();
    if (!muted && volume > 0) {
      const audio = new Audio(`${SERVER_URL}${data.sound_url}`);
      audio.volume = volume;
      currentAudio = audio;
      audio.addEventListener("ended", () => {
        if (currentAudio === audio) currentAudio = null;
        if (playSeq === seq) set({ playingSound: null });
      });
      audio.play().catch(() => {
        // Play never started → no 'ended' will fire; drop the stale handle.
        if (currentAudio === audio) currentAudio = null;
      });
    }

    // Fallback clear of the indicator (e.g. when muted, no 'ended' fires).
    // Guarded by the play token so an older play can't clear a newer one.
    const sound = get().sounds.find((s) => s.id === data.sound_id);
    const duration = sound?.duration_ms ?? 3000;
    setTimeout(() => {
      if (playSeq === seq) set({ playingSound: null });
    }, duration + 200);
  },

  // Still drops the list, even though it is no longer scoped to one server: this also closes
  // the panel, and the panel refetches when it is next opened — so nothing goes stale. It is
  // also, in practice, what clears one user's sounds out of the next one's session, since the
  // SPA never reloads on logout and nothing else resets this store.
  clearForServerSwitch: () => {
    stopCurrentAudio();
    ++catalogRequest;
    set({ sounds: EMPTY, isLoading: false, loadFailed: false, panelAnchor: null, playingSound: null });
  },
}));

function leaveSoundTarget() {
  const board = useSoundboardStore.getState();
  board.stopPlayback();
  board.closePanel();
}

useVoiceStore.subscribe((state, prev) => {
  if (state.currentVoiceChannelId !== prev.currentVoiceChannelId) {
    leaveSoundTarget();
  } else if ((state.currentVoiceChannelId || state.voiceTarget?.kind === "call") && roomDeafened(state) && !roomDeafened(prev)) {
    useSoundboardStore.getState().stopPlayback();
  }
});

useP2PCallStore.subscribe((state, prev) => {
  if (activeSoundCall(state) !== activeSoundCall(prev)) {
    leaveSoundTarget();
  } else if (state.isDeafened && !prev.isDeafened) {
    useSoundboardStore.getState().stopPlayback();
  }
});
