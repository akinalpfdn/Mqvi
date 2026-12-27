/**
 * voiceStore — Voice channel state management.
 *
 * Composes three slices:
 * - voiceSettingsSlice: persisted voice settings (input mode, PTT, volumes, devices)
 * - voiceWsSlice: WebSocket event handlers (voice state sync/update, force disconnect)
 * - voiceScreenShareSlice: screen share watch/focus actions
 *
 * This file keeps the core connection + controls (join/leave/mute/deafen/stream).
 *
 * Discord-like behaviors:
 * - Mute toggle: if deafened, deafen is disabled first
 * - Deafen toggle: enabling deafen also mutes; disabling deafen also unmutes
 * - A user can only be in one voice channel at a time
 */

import { create } from "zustand";
import type { VoiceLeaveReason, VoiceState, VoiceStateUpdateData, VoiceTokenResponse } from "../types";
import * as voiceApi from "../api/voice";
import { voiceRequest } from "../api/voiceTimeout";
import {
  startVoiceCallService,
  usesNativeVoice, nativeVoiceConnect, stopNativeVoiceSession,
  nativeVoiceSetMic, nativeVoiceSetDeafened, stopNativeScreenShare,
} from "../utils/nativePlugins";
import { ensureMicPermission } from "../utils/devicePermissions";
import { ensureFreshToken, isTransientStatus } from "../api/client";
import type { TokenOutcome } from "./shared/voiceRejoin";
import { useToastStore } from "./toastStore";
import i18n from "../i18n";
import { useServerStore } from "./serverStore";
import { useAuthStore } from "./authStore";
import { storedVoiceModeration } from "./voiceModerationStore";
import {
  closeAudioContext,
  playMuteOnSound,
  playMuteOffSound,
  playDeafenOnSound,
  playDeafenOffSound,
} from "../utils/sounds";
import { bindChannelActivity } from "../native/channelActivity";
import { markVoiceActive, clearVoiceRecoveryMark } from "./shared/voiceRecovery";
import { endP2PCallForVoice, releaseCallReservation } from "./shared/p2pCallControl";
import { INSTANCE_ID } from "../utils/deviceId";
import { ifCallOutlives } from "../utils/callShareEnd";
import { randomId } from "../utils/randomId";
import {
  createVoiceSettingsSlice,
  type VoiceSettingsSlice,
  type InputMode,
  type ScreenShareQuality,
} from "./slices/voiceSettingsSlice";
import {
  createVoiceWsSlice,
  type VoiceWsSlice,
} from "./slices/voiceWsSlice";
import {
  createVoiceScreenShareSlice,
  type VoiceScreenShareSlice,
} from "./slices/voiceScreenShareSlice";
import {
  HELPER_EXIT_SOURCE_GONE,
  hasCaptureHelper,
  sharpShareEncoding,
  type NativeEngine,
} from "../utils/publishEngine";

export type { InputMode, ScreenShareQuality };

// Lazy getter for the current user's id. Used to scrub our own voice entry
// on leave — circular import avoided via getState().
/**
 * The user's own server mute / deafen in serverId as the server keeps them, for a session starting
 * there; null while that server's list has not arrived (the server's join event then says).
 */
function ownServerFlags(serverId: string | null | undefined): { isServerMuted: boolean; isServerDeafened: boolean } | null {
  const ownId = getOwnUserId();
  if (!ownId || !serverId) return null;
  const stored = storedVoiceModeration(serverId, ownId);
  return stored ? { isServerMuted: stored.server_muted, isServerDeafened: stored.server_deafened } : null;
}

function getOwnUserId(): string | null {
  return useAuthStore.getState().user?.id ?? null;
}

// ─── Mute/Deafen persistence ───
// Stored separately from voice settings: per-device, never synced to server.
// Without this, reload resets to unmuted — a privacy risk for anyone who
// intentionally joined muted and briefly disconnects.
const MUTE_STATE_KEY = "mqvi_voice_mute_state";


function loadMuteState(): { isMuted: boolean; isDeafened: boolean } {
  try {
    const raw = localStorage.getItem(MUTE_STATE_KEY);
    if (!raw) return { isMuted: false, isDeafened: false };
    const parsed = JSON.parse(raw) as { isMuted?: boolean; isDeafened?: boolean };
    return {
      isMuted: !!parsed.isMuted,
      isDeafened: !!parsed.isDeafened,
    };
  } catch {
    return { isMuted: false, isDeafened: false };
  }
}

function saveMuteState(state: { isMuted: boolean; isDeafened: boolean }): void {
  try {
    localStorage.setItem(MUTE_STATE_KEY, JSON.stringify(state));
  } catch {
    /* localStorage full or inaccessible */
  }
}

const initialMuteState = loadMuteState();

/** Where a helper's share goes: its room's token, and the log of what went wrong with it, come from here. */
type SharePlace = { serverId: string; channelId: string } | { callId: string };

/**
 * Why a helper engine did not start, carried back to whoever asked for it.
 *
 * `reason` is absent when nothing was attempted — no active channel, no Electron bridge. That is
 * not a fallback and must not be announced or logged as one; only the two real failures carry a
 * reason, along with what is needed to report them. `cancelled`: the share was stopped, or the call
 * ended, while the helper came up — nothing to report and nothing to fall back to.
 */
export type NativeCaptureFailure =
  | { ok: false; reason?: undefined; cancelled?: true }
  | {
      ok: false;
      cancelled?: undefined;
      engine: NativeEngine;
      reason: voiceApi.ScreenShareFallbackReason;
      detail?: string;
      place: SharePlace;
    };

export type NativeCaptureResult = { ok: true } | NativeCaptureFailure;

export type VoiceTarget =
  | { kind: "channel"; channelId: string; serverId: string | null }
  | { kind: "call"; callId: string };

type VoiceCoreState = {
  /** Channel IDs below are projections for channel-only state and events. */
  voiceTarget: VoiceTarget | null;
  /** channelId -> VoiceState[] mapping */
  voiceStates: Record<string, VoiceState[]>;
  currentVoiceChannelId: string | null;
  /** Server owning the current voice channel — used to disconnect on server leave/delete. */
  currentVoiceServerId: string | null;
  isMuted: boolean;
  isDeafened: boolean;
  isStreaming: boolean;
  /** A helper engine is live ("Smooth Video", or "Sharp Video" on HDR): it publishes {userId}_ss */
  isNativeCapturing: boolean;
  /** Which helper engine is live and since when; null exactly when isNativeCapturing is false. */
  nativeCapture: { engine: NativeEngine; startedAt: number } | null;
  /**
   * Whether this machine can hardware-encode — "Smooth Video" needs it. null until asked, or if
   * the probe could not answer (then it is offered as before). Never persisted: it belongs to this
   * machine, while the smooth/sharp preference is the account's and stays untouched.
   */
  smoothCaptureSupported: boolean | null;
  loadSmoothCaptureSupport: () => Promise<void>;
  /**
   * Whether this system can capture a share's audio: Windows, and macOS from 13. null until asked.
   * Where it is false the picker hides "share audio" rather than offer sound that never goes.
   */
  shareAudioSupported: boolean | null;
  loadShareAudioSupport: () => Promise<void>;
  /** desktopCapturer id of the source being shared ("window:<HWND>:0" / "screen:<id>:0").
   *  Set by the picker; the audio capture needs it to scope itself to the share. */
  pickedShareSourceId: string | null;
  /** Server-enforced mute — admin silenced this user's mic */
  isServerMuted: boolean;
  /** Server-enforced deafen — admin silenced all audio for this user */
  isServerDeafened: boolean;
  livekitUrl: string | null;
  livekitToken: string | null;
  voiceRoomName: string | null;
  /** Room-level E2EE passphrase (SFrame) */
  e2eePassphrase: string | null;
  /** Monotonically increasing — discards stale API responses */
  _joinGeneration: number;
  /** Bumped by every helper start and stop: a start that sees it move was overtaken. */
  _nativeCaptureEpoch: number;
  /**
   * A server move handed to the native engine (stores/shared/voiceMove.ts): the page waits for the engine
   * instead of tearing the call down, and moves the call itself only on the server's voice_move_fallback
   * for this move, in this call (joinId).
   */
  _pendingMove: PendingVoiceMove | null;

  /** Currently speaking users — transient, not persisted */
  activeSpeakers: Record<string, boolean>;

  /** LiveKit signal server round-trip time (ms) */
  rtt: number;

  /** Set when another app of the user took the call over: the drop that follows is not rejoined. Cleared on every join. */
  wasReplaced: boolean;

  /** Names this call on every voice_join and leave. Written with the channel, so nothing sent can name the last call. */
  voiceJoinId: string | null;
  /** The server said it applied this call's join (`voice_joined`). Until then the join is re-sent as one. */
  voiceJoinAcked: boolean;

  /** The server binds a call to the app that joined it (`ready.voice_ownership`): intents, scoped leaves, /voice/self. */
  serverVoiceOwnership: boolean;

  /** When the voice connection started trying to come back; null while it is up. */
  voiceReconnectingSince: number | null;

  /** channelId → call start time (Unix ms). Populated by server; empty when channel has no participants. */
  channelTimers: Record<string, number>;

  /** Tab close voice leave callback — registered by useVoice hook */
  _onLeaveCallback: ((reason: VoiceLeaveReason) => void) | null;
  /** Generic WS send callback — avoids prop drilling for deep components */
  _wsSend: ((op: string, data?: unknown) => void) | null;
  /** The page's LiveKit room, for a move that swaps rooms without leaving the call (web and desktop). */
  _voiceRoomControl: VoiceRoomControl | null;
};

/** Disconnects the page's LiveKit room by our own hand (a client-initiated drop, which VoiceProvider leaves alone). */
export type VoiceRoomControl = { disconnectForMove: () => Promise<void> };

/** A move handed to the native engine and awaited by the page (stores/shared/voiceMove.ts). */
export type PendingVoiceMove = {
  seq: number;
  channelId: string;
  serverId?: string;
  channelName?: string;
  /** The call the move was made in: a join of the user's own since gives the call another id. */
  joinId: string | null;
};

/** Where a moved call goes, and the target room's connection. */
export type VoiceSessionMove = {
  roomName?: string;
  channelId: string;
  serverId: string | null;
  url: string;
  token: string;
  e2eePassphrase: string | null;
  /**
   * The user's own channel switch: a new call, so it gets its own join id and the old channel's server
   * mute and deafen end with the old call. Our entry moves to the target's list at once.
   */
  newCall?: boolean;
  /** The target's name, for our entry in its list until the server's join replaces it. */
  channelName?: string;
};

/** A call the server already has, continued under its join id: followed after a move, recovered after a reload. */
export type VoiceCallContinued = { joinId: string; acked: boolean };

type VoiceCoreActions = {
  /** serverId defaults to the server on screen; `call` continues a call the server has (a move, a reload). */
  joinVoiceChannel: (channelId: string, serverId?: string, call?: VoiceCallContinued) => Promise<VoiceTokenResponse | null>;
  /** The server applied the join joinId. */
  acknowledgeVoiceJoin: (joinId: string) => void;
  /** A rejoin's token, returned and not written (see applyVoiceToken), or why there is none. */
  /** serverId defaults to the call's own server, then the one on screen. */
  fetchVoiceToken: (channelId: string, serverId?: string, signal?: AbortSignal) => Promise<TokenOutcome<VoiceTokenResponse>>;
  /** The same call in another room, never passing through "not in voice"; the old room's shares end. */
  _moveSession: (move: VoiceSessionMove) => void;
  /** Connects with a token fetched for channelId; false when the app left or moved since. */
  applyVoiceToken: (channelId: string, token: VoiceTokenResponse) => boolean;
  /** Marks the voice connection as coming back, from now unless it already was; returns since when. */
  markVoiceReconnecting: () => number;
  clearVoiceReconnecting: () => void;
  leaveVoiceChannel: () => void;
  /**
   * Local teardown shared by every way out of voice — a leave, a kick, an AFK kick, a deleted
   * channel. `extra` carries what only one path sets. Sends nothing to the server.
   */
  _teardownSession: (extra?: Partial<VoiceStore>) => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  setStreaming: (isStreaming: boolean) => void;
  /**
   * Hand the share to the native helper (Electron/Windows) instead of getDisplayMedia: "smooth" is
   * WGC + hardware encode, "sharp_hdr" is the same capture tone-mapped into software VP9 for an HDR
   * display. Resolves not-ok if it couldn't start, so the caller can fall back to the browser.
   */
  startNativeCapture: (sourceId: string, engine: NativeEngine) => Promise<NativeCaptureResult>;
  /**
   * Tell the user, and the operator, that a helper engine did not start.
   *
   * Separate from starting it because only the caller knows whether the failure is worth
   * announcing: backing out of the picker while the helper comes up also lands here, and warning
   * someone about a thing they just cancelled — then filing it as a fallback — makes the log worse
   * rather than better.
   */
  reportNativeFallback: (failure: NativeCaptureFailure) => void;
  stopNativeCapture: () => void;
  /**
   * The helper exited on its own mid-share. Its source closing is the user's doing and ends the
   * share quietly, as the browser engine does; anything else is a failure, shown and reported.
   */
  endNativeCaptureByHelper: (exitCode: number | null, said: string) => void;
  setPickedShareSourceId: (sourceId: string | null) => void;
  setRtt: (rtt: number) => void;
  setActiveSpeakers: (speakerIds: string[]) => void;
  registerOnLeave: (fn: ((reason: VoiceLeaveReason) => void) | null) => void;
  registerWsSend: (fn: ((op: string, data?: unknown) => void) | null) => void;
  registerVoiceRoomControl: (control: VoiceRoomControl | null) => void;
  setServerVoiceOwnership: (supported: boolean) => void;
};

export type VoiceStore =
  & VoiceCoreState
  & VoiceCoreActions
  & VoiceSettingsSlice
  & VoiceWsSlice
  & VoiceScreenShareSlice;

// Re-export so legacy direct imports still resolve
export type { VoiceStateUpdateData };

/** The DM or group call this app is in, null in a channel or outside voice. */
export function currentCallId(): string | null {
  const { voiceTarget } = useVoiceStore.getState();
  return voiceTarget?.kind === "call" ? voiceTarget.callId : null;
}

/**
 * The voice channel's server, not the one on screen: someone in voice can be browsing another server,
 * and a token asked of that one is refused — the share would fall back for no reason.
 */
function sharePlace(state: VoiceStore): SharePlace | null {
  if (state.voiceTarget?.kind === "call") return { callId: state.voiceTarget.callId };
  const serverId = state.currentVoiceServerId ?? useServerStore.getState().activeServerId;
  const channelId = state.currentVoiceChannelId;
  return serverId && channelId ? { serverId, channelId } : null;
}

type HelperGrant = { url: string; token: string; e2eePassphrase: string | null };

/**
 * The helper's own connection to the room, as {userId}_ss. A channel's room has a key and a call's has
 * none; an answer that says anything else is a failure, never a share sent unencrypted by accident.
 */
async function helperGrant(place: SharePlace): Promise<HelperGrant | { error?: string }> {
  if ("callId" in place) {
    const { success, data, error } = await voiceApi.getCallScreenShareToken(place.callId, INSTANCE_ID);
    if (!success || !data) return { error };
    if (data.e2ee_enabled !== false) return { error: "the call's room is encrypted" };
    return { url: data.url, token: data.token, e2eePassphrase: null };
  }
  const { success, data, error } = await voiceApi.getScreenShareToken(place.serverId, place.channelId);
  if (!success || !data?.e2ee_passphrase) return { error };
  return { url: data.url, token: data.token, e2eePassphrase: data.e2ee_passphrase };
}

export const useVoiceStore = create<VoiceStore>((set, get, store) => ({
  // ─── Slices ───
  ...createVoiceSettingsSlice(set, get, store),
  ...createVoiceWsSlice(set, get, store),
  ...createVoiceScreenShareSlice(set, get, store),

  // ─── Core State ───
  voiceStates: {},
  voiceTarget: null,
  currentVoiceChannelId: null,
  currentVoiceServerId: null,
  isMuted: initialMuteState.isMuted,
  isDeafened: initialMuteState.isDeafened,
  isStreaming: false,
  isNativeCapturing: false,
  nativeCapture: null,
  smoothCaptureSupported: null,
  shareAudioSupported: null,
  pickedShareSourceId: null,
  isServerMuted: false,
  isServerDeafened: false,
  livekitUrl: null,
  livekitToken: null,
  voiceRoomName: null,
  e2eePassphrase: null,
  _joinGeneration: 0,
  _nativeCaptureEpoch: 0,
  _pendingMove: null,
  activeSpeakers: {},
  channelTimers: {},
  rtt: 0,
  wasReplaced: false,
  voiceJoinId: null,
  voiceJoinAcked: false,
  serverVoiceOwnership: false,
  voiceReconnectingSince: null,
  _onLeaveCallback: null,
  _wsSend: null,
  _voiceRoomControl: null,

  // ─── Core Actions ───

  registerOnLeave: (fn) => set({ _onLeaveCallback: fn }),
  registerWsSend: (fn) => set({ _wsSend: fn }),
  registerVoiceRoomControl: (control) => set({ _voiceRoomControl: control }),
  setServerVoiceOwnership: (supported) => set({ serverVoiceOwnership: supported }),

  acknowledgeVoiceJoin: (joinId) => {
    if (get().voiceJoinId === joinId) set({ voiceJoinAcked: true });
  },

  joinVoiceChannel: async (channelId: string, explicitServerId?: string, call?: VoiceCallContinued) => {
    try {
      const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
      if (!serverId) return null;

      const previousTarget = get().voiceTarget;
      const gen = get()._joinGeneration + 1;
      set({ _joinGeneration: gen });
      // On mobile, ensure microphone permission before proceeding
      const micGranted = await ensureMicPermission();
      if (!micGranted) {
        console.warn("[voiceStore] Microphone permission denied");
        return null;
      }

      if (get()._joinGeneration !== gen || get().voiceTarget !== previousTarget) return null;
      // Accepted calls reserve both participants on the server. A ringing
      // call, however, is only retired once a channel token is available.
      const released = await releaseCallReservation(async () => {
        const check = await voiceApi.checkVoiceEntry(serverId, channelId).catch(() => null);
        if (get()._joinGeneration !== gen || get().voiceTarget !== previousTarget) return false;
        if (check?.success && check.data?.can_join) return true;
        useToastStore.getState().addToast("error", i18n.t("voice:channelSwitchFailed"), 6000);
        return false;
      });
      if (!released) return null;
      if (get()._joinGeneration !== gen) return null;
      // A native handover or an earlier swap can outlive the move grant.
      // Reloads and unacknowledged joins still need ordinary admission.
      const recovery = call?.acked && get().serverVoiceOwnership
        ? { instance_id: INSTANCE_ID, join_id: call.joinId } : undefined;
      const request = async (signal?: AbortSignal) => {
        const active = () => !signal?.aborted && get()._joinGeneration === gen;
        const token = () => signal
          ? voiceApi.getVoiceToken(serverId, channelId, signal, recovery)
          : voiceApi.getVoiceToken(serverId, channelId);
        await ensureFreshToken();
        if (!active()) return null;
        const response = await token();
        if (!response.success && response.error?.includes("401") && active()) {
          const refreshed = await ensureFreshToken();
          if (refreshed && active()) return token();
        }
        return response;
      };
      // A click queued behind a move must not wait on a lost token reply.
      const response = call?.acked ? await voiceRequest(request) : await request();

      // Discard stale response if generation changed (leave/join interleaved)
      if (!response || get()._joinGeneration !== gen) {
        return null;
      }

      if (!response.success || !response.data) {
        console.error("[voiceStore] Failed to get voice token:", response.error);
        return null;
      }

      // Only once the join is certain; before the native connect, which the bridge runs after this teardown.
      if (!await endP2PCallForVoice()) return null;
      // A second join/leave can supersede us while native P2P releases its session.
      if (get()._joinGeneration !== gen) return null;

      // isMuted is left untouched — PTT idle (mic off until key press) is
      // enforced at the track level by VoiceStateManager, not via mute state.
      const initialMuted = get().isMuted;
      const initialDeafened = get().isDeafened;

      const target: VoiceTarget = { kind: "channel", channelId, serverId };
      set({
        voiceTarget: target,
        currentVoiceChannelId: channelId,
        currentVoiceServerId: serverId,
        livekitUrl: response.data.url,
        livekitToken: response.data.token,
        voiceRoomName: response.data.room_name ?? null,
        e2eePassphrase: response.data.e2ee_passphrase ?? null,
        isStreaming: false,
        // A takeover of the previous call must not silence this one's first real drop.
        wasReplaced: false,
        voiceJoinId: call?.joinId ?? randomId(),
        voiceJoinAcked: call?.acked ?? false,
        // A new call starts with the flags the server keeps for this server. A call carried on (a reload's
        // recovery, a move followed by leave and join) already holds the server's own for it.
        ...(call ? null : ownServerFlags(serverId)),
      });

      // Remember this tab owns the voice session — enables F5 recovery
      // for THIS tab only, prevents unrelated tabs/windows from auto-joining.
      bindChannelActivity(get().voiceJoinId);
      markVoiceActive(channelId, get().voiceJoinId ?? "");

      // Mobile apps: connect natively (audio works in background)
      // Other platforms: VoiceProvider connects via LiveKitRoom props
      if (usesNativeVoice()) {
        await nativeVoiceConnect(
          response.data.url,
          response.data.token,
          initialMuted,
          initialDeafened,
          response.data.e2ee_passphrase ?? null,
          response.data.move_key ?? null,
        );
      }

      // A later switch may only be probing a channel it cannot join. Once
      // published, this session owns completion until its target is replaced.
      if (get().voiceTarget !== target || get().currentVoiceChannelId !== channelId) return null;
      // Start native foreground service for background audio (mobile only)
      startVoiceCallService();

      return response.data;
    } catch (err) {
      console.error("[voiceStore] Voice join error:", err);
      return null;
    }
  },

  applyVoiceToken: (channelId: string, token: VoiceTokenResponse) => {
    // Left or moved while the token was fetched (a force disconnect, a force move): writing it
    // now would connect the room again behind the user's back. connect follows the token alone.
    if (get().currentVoiceChannelId !== channelId) return false;

    // Hot-swap only connection credentials — keep all other state intact.
    // This avoids the connect=false→true transition that causes LiveKitRoom
    // to create multiple Room instances (the DUPLICATE_IDENTITY ping-pong).
    set({
      livekitUrl: token.url,
      livekitToken: token.token,
      voiceRoomName: token.room_name ?? null,
      e2eePassphrase: token.e2ee_passphrase ?? null,
    });
    return true;
  },

  fetchVoiceToken: async (channelId: string, explicitServerId?: string, signal?: AbortSignal) => {
    try {
      const serverId = explicitServerId ?? get().currentVoiceServerId ?? useServerStore.getState().activeServerId;
      if (!serverId) return { failure: "refused" };

      const { currentVoiceChannelId, voiceJoinId, voiceJoinAcked, serverVoiceOwnership } = get();
      const recovery = currentVoiceChannelId === channelId && voiceJoinId && voiceJoinAcked && serverVoiceOwnership
        ? { instance_id: INSTANCE_ID, join_id: voiceJoinId } : undefined;
      await ensureFreshToken();
      if (signal?.aborted) return { failure: "transient" };
      if (get().voiceJoinId !== voiceJoinId || get().currentVoiceChannelId !== currentVoiceChannelId) {
        return { failure: "refused" };
      }
      const response = signal || recovery
        ? await voiceApi.getVoiceToken(serverId, channelId, signal, recovery)
        : await voiceApi.getVoiceToken(serverId, channelId);

      if (!response.success || !response.data) {
        return { failure: isTransientStatus(response.httpStatus) ? "transient" : "refused" };
      }
      return { token: response.data };
    } catch (err) {
      // No answer at all (offline, DNS, the auth refresh failing on the network).
      console.error("[voiceStore] fetchVoiceToken error:", err);
      return { failure: "transient" };
    }
  },

  markVoiceReconnecting: () => {
    const since = get().voiceReconnectingSince ?? Date.now();
    if (get().voiceReconnectingSince === null) set({ voiceReconnectingSince: since });
    return since;
  },

  clearVoiceReconnecting: () => {
    if (get().voiceReconnectingSince !== null) set({ voiceReconnectingSince: null });
  },

  _moveSession: (move) => {
    const { watchingScreenShares, _wsSend, isStreaming, currentVoiceChannelId, voiceStates } = get();
    // The old room's shares are gone with it, as on a leave.
    if (_wsSend) {
      for (const streamerId of Object.keys(watchingScreenShares)) {
        _wsSend("screen_share_watch", { streamer_user_id: streamerId, watching: false });
      }
    }
    // A share publishes into the old room (the desktop helper, the phone's own room): a move ends it, as a leave does.
    // Asked even with none live: one still coming up would go on into the old room.
    void window.electronAPI?.stopGameCapture();
    if (isStreaming) {
      stopNativeScreenShare().catch((err: unknown) => {
        console.error("[voiceStore] Failed to stop the native screen share:", err);
      });
    }

    set({
      voiceTarget: { kind: "channel", channelId: move.channelId, serverId: move.serverId },
      currentVoiceChannelId: move.channelId,
      currentVoiceServerId: move.serverId,
      livekitUrl: move.url,
      livekitToken: move.token,
      voiceRoomName: move.roomName ?? null,
      e2eePassphrase: move.e2eePassphrase,
      isStreaming: false,
      isNativeCapturing: false,
      nativeCapture: null,
      _nativeCaptureEpoch: get()._nativeCaptureEpoch + 1,
      pickedShareSourceId: null,
      watchingScreenShares: {},
      screenShareViewers: {},
      // nativeScreenShares stays: the native engine owns it and reports the new room's itself, an empty
      // list when it leaves the old room and the new one once in. A move reports that list just before
      // nativeVoiceMoved, and clearing it here dropped the target's shares (measured 2026-12-11).
      activeSpeakers: {},
      rtt: 0,
      voiceReconnectingSince: null,
    });
    if (move.newCall) {
      // A new call in the target: the server keeps its flags per server, so they follow the user there.
      const flags = ownServerFlags(move.serverId) ?? { isServerMuted: false, isServerDeafened: false };
      // Moved, not removed: a list one row short until the server's join arrives made a sidebar scrolled
      // to the bottom jump (2026-12-11). The server's leave and join then find it already in place.
      const ownId = getOwnUserId();
      const oldList = currentVoiceChannelId ? voiceStates[currentVoiceChannelId] : undefined;
      const own = ownId ? oldList?.find((s) => s.user_id === ownId) : undefined;
      const moved = { ...voiceStates };
      if (own && currentVoiceChannelId && oldList) {
        const kept = oldList.filter((s) => s.user_id !== ownId);
        if (kept.length === 0) delete moved[currentVoiceChannelId];
        else moved[currentVoiceChannelId] = kept;
        moved[move.channelId] = [
          ...(moved[move.channelId] ?? []).filter((s) => s.user_id !== ownId),
          {
            ...own,
            channel_id: move.channelId,
            channel_name: move.channelName ?? own.channel_name,
            server_id: move.serverId ?? own.server_id,
            is_streaming: false,
            is_camera_on: false,
            is_server_muted: flags.isServerMuted,
            is_server_deafened: flags.isServerDeafened,
          },
        ];
      }
      set({
        voiceStates: moved,
        voiceJoinId: randomId(),
        voiceJoinAcked: false,
        ...flags,
        wasReplaced: false,
        _pendingMove: null,
      });
    }
    bindChannelActivity(get().voiceJoinId);
    markVoiceActive(move.channelId, get().voiceJoinId ?? "");
  },

  leaveVoiceChannel: () => {
    if (get().voiceTarget?.kind === "call") return;
    // Send unwatch WS events for all active screen share watches before clearing
    const { watchingScreenShares, _wsSend } = get();
    if (_wsSend) {
      for (const streamerId of Object.keys(watchingScreenShares)) {
        _wsSend("screen_share_watch", { streamer_user_id: streamerId, watching: false });
      }
    }

    get()._teardownSession({ _joinGeneration: get()._joinGeneration + 1 });
  },

  _teardownSession: (extra) => {
    bindChannelActivity(null);
    clearVoiceRecoveryMark();
    const target = get().voiceTarget;
    stopNativeVoiceSession(target?.kind === "call" ? target.callId : undefined);

    const { currentVoiceChannelId, voiceStates } = get();

    // Proactively scrub our own entry from the participant map. The server's
    // voice_state_update(leave) may never reach us — e.g. when leaving a server
    // removes us from that server's broadcast index before the voice leave fires.
    // Without this, rejoining the server would show ourselves as a phantom voice
    // participant until another event rebuilds the map. Not when another app of the user took the
    // call: the user is still in voice there, and the server's list says where.
    let newVoiceStates = voiceStates;
    if (!extra?.wasReplaced && currentVoiceChannelId && voiceStates[currentVoiceChannelId]) {
      const ownId = getOwnUserId();
      if (ownId) {
        const filtered = voiceStates[currentVoiceChannelId].filter((s) => s.user_id !== ownId);
        newVoiceStates = { ...voiceStates };
        if (filtered.length === 0) {
          delete newVoiceStates[currentVoiceChannelId];
        } else {
          newVoiceStates[currentVoiceChannelId] = filtered;
        }
      }
    }

    // The helper outlives the JS. Asked even with none live: one still coming up would go on sharing
    // after the call was left.
    void window.electronAPI?.stopGameCapture();
    // The phone's share runs in its own native room. PhoneScreenShareSync stops it when isStreaming
    // turns off, but it unmounts in the same update that clears it below, so it never would.
    if (get().isStreaming) {
      stopNativeScreenShare().catch((err: unknown) => {
        console.error("[voiceStore] Failed to stop the native screen share:", err);
      });
    }

    set({
      voiceStates: newVoiceStates,
      voiceTarget: null,
      currentVoiceChannelId: null,
      currentVoiceServerId: null,
      livekitUrl: null,
      livekitToken: null,
      voiceRoomName: null,
      e2eePassphrase: null,
      // isMuted/isDeafened intentionally NOT reset — they persist across sessions
      isStreaming: false,
      isNativeCapturing: false,
      nativeCapture: null,
      // A helper still coming up for this session must not claim the next one.
      _nativeCaptureEpoch: get()._nativeCaptureEpoch + 1,
      pickedShareSourceId: null,
      // Out of voice nothing enforces them; the next session takes the server's (ownServerFlags, join event).
      isServerMuted: false,
      isServerDeafened: false,
      activeSpeakers: {},
      watchingScreenShares: {},
      screenShareViewers: {},
      nativeScreenShares: [],
      rtt: 0,
      voiceReconnectingSince: null,
      voiceJoinId: null,
      voiceJoinAcked: false,
      // A move still awaited for this call must not join after it ended.
      _pendingMove: null,
      ...extra,
    });

    // Release AudioContext memory (2-5MB + accumulated node refs)
    closeAudioContext();
  },

  toggleMute: () => {
    const { isMuted, isDeafened, voiceTarget } = get();
    const callId = voiceTarget?.kind === "call" ? voiceTarget.callId : undefined;

    if (isDeafened) {
      set({ isDeafened: false, isMuted: !isMuted });
      if (usesNativeVoice()) {
        nativeVoiceSetDeafened(false, callId);
        nativeVoiceSetMic(isMuted, callId); // was muted, now toggling
      }
    } else {
      set({ isMuted: !isMuted });
      if (usesNativeVoice()) {
        nativeVoiceSetMic(isMuted, callId); // was muted → enable, was unmuted → disable
      }
    }
    saveMuteState({ isMuted: get().isMuted, isDeafened: get().isDeafened });
    if (get().isMuted) playMuteOnSound();
    else playMuteOffSound();
  },

  toggleDeafen: () => {
    const { isDeafened, voiceTarget } = get();
    const callId = voiceTarget?.kind === "call" ? voiceTarget.callId : undefined;

    if (!isDeafened) {
      // Deafen on -> mute also on (Discord behavior)
      set({ isDeafened: true, isMuted: true });
      if (usesNativeVoice()) {
        nativeVoiceSetDeafened(true, callId);
        nativeVoiceSetMic(false, callId);
      }
    } else {
      // Deafen off -> unmute too (Discord behavior)
      set({ isDeafened: false, isMuted: false });
      if (usesNativeVoice()) {
        nativeVoiceSetDeafened(false, callId);
        nativeVoiceSetMic(true, callId);
      }
    }
    saveMuteState({ isMuted: get().isMuted, isDeafened: get().isDeafened });
    if (get().isDeafened) playDeafenOnSound();
    else playDeafenOffSound();
  },

  setStreaming: (isStreaming: boolean) => {
    set({ isStreaming });
  },

  startNativeCapture: async (sourceId, engine) => {
    const place = sharePlace(get());
    // Not reportable: nothing was attempted, and no share is routed to the helper without these.
    if (!place || !window.electronAPI) return { ok: false };
    // Before the token round-trip, not after: the helper ships only on Windows and macOS, so
    // anywhere else this would mint a screen-share token and hand the room passphrase to a path that
    // only rejects it. Also not reportable: shares are only routed to the helper where it exists, so
    // nothing was attempted.
    if (!hasCaptureHelper(window.electronAPI.platform)) return { ok: false };

    const epoch = get()._nativeCaptureEpoch + 1;
    set({ _nativeCaptureEpoch: epoch });
    const overtaken = () => get()._nativeCaptureEpoch !== epoch;

    const grant = await helperGrant(place).catch((err: unknown) => ({ error: String(err) }));
    // A stop here finds no helper in main to end; this start must not bring one up after it.
    if (overtaken()) return { ok: false, cancelled: true };
    if (!("token" in grant)) return { ok: false, engine, reason: "no_token", detail: grant.error, place };
    const quality = get().screenShareQuality;
    // Resolves only once the helper is really publishing — a false here means nothing was ever
    // on the wire, so the caller can still fall back to the browser.
    const res = await window.electronAPI.startGameCapture({
      ...grant,
      sourceId,
      // The same setting "Sharp Video" already honours — a cap on the stream, not the capture.
      maxHeight: quality === "720p" ? 720 : 1080,
      ...(engine === "sharp_hdr"
        ? { engine: "sharp" as const, maxBitrate: sharpShareEncoding(quality).maxBitrate }
        : {}),
    });
    // Main ends a helper that a later stop or start overtook; the store must not claim it.
    if (overtaken()) return { ok: false, cancelled: true };
    if (!res.started) {
      return { ok: false, engine, reason: "helper_failed", detail: res.error, place };
    }
    // VoiceStateManager announces the share from isNativeCapturing, so nothing to broadcast here.
    set({ isNativeCapturing: true, nativeCapture: { engine, startedAt: Date.now() } });
    return { ok: true };
  },

  loadShareAudioSupport: async () => {
    const api = window.electronAPI;
    if (!api) {
      set({ shareAudioSupported: false });
      return;
    }
    // A failed ask keeps the switch, as before: hiding it over an IPC hiccup would lose a feature.
    const supported = await api.getShareAudioSupport().catch(() => null);
    set({ shareAudioSupported: supported });
  },

  loadSmoothCaptureSupport: async () => {
    const api = window.electronAPI;
    if (!api || !hasCaptureHelper(api.platform)) {
      set({ smoothCaptureSupported: false });
      return;
    }
    const supported = await api.getSmoothCaptureSupport().catch(() => null);
    set({ smoothCaptureSupported: supported });
  },

  reportNativeFallback: (failure) => {
    if (!failure.reason) return; // nothing was attempted — see startNativeCapture
    useToastStore
      .getState()
      .addToast(
        "warning",
        i18n.t(failure.engine === "sharp_hdr" ? "voice:hdrSharpFellBack" : "voice:smoothFellBackToSharp")
      );
    const { place, engine, reason, detail } = failure;
    if ("callId" in place) void voiceApi.reportCallScreenShareFallback(place.callId, engine, reason, detail);
    else void voiceApi.reportScreenShareFallback(place.serverId, place.channelId, engine, reason, detail);
  },

  stopNativeCapture: () => {
    void window.electronAPI?.stopGameCapture();
    set({ isNativeCapturing: false, nativeCapture: null, _nativeCaptureEpoch: get()._nativeCaptureEpoch + 1 });
  },

  endNativeCaptureByHelper: (exitCode, said) => {
    const { isNativeCapturing, nativeCapture } = get();
    if (!isNativeCapturing) return; // we stopped it ourselves
    const place = sharePlace(get());
    get().stopNativeCapture();

    const engine = nativeCapture?.engine ?? "smooth";
    const aliveMs = nativeCapture ? Date.now() - nativeCapture.startedAt : 0;
    const sourceGone = exitCode === HELPER_EXIT_SOURCE_GONE;
    const reason = sourceGone ? "track_ended" : "helper_exited";
    const detail = sourceGone ? undefined : said || `exit ${exitCode}`;
    const warn = () => {
      if (sourceGone) return;
      useToastStore
        .getState()
        .addToast(
          "error",
          i18n.t(engine === "sharp_hdr" ? "voice:sharpCaptureStopped" : "voice:smoothCaptureStopped")
        );
    };

    if (place && "callId" in place) {
      const { callId } = place;
      ifCallOutlives(callId, currentCallId, () => {
        warn();
        void voiceApi.reportCallScreenShareStop(callId, engine, reason, aliveMs, detail);
      });
      return;
    }
    warn();
    if (place) void voiceApi.reportScreenShareStop(place.serverId, place.channelId, engine, reason, aliveMs, detail);
  },

  setPickedShareSourceId: (sourceId) => {
    set({ pickedShareSourceId: sourceId });
  },

  setRtt: (rtt) => set({ rtt }),

  setActiveSpeakers: (speakerIds) => {
    const map: Record<string, boolean> = {};
    for (const id of speakerIds) {
      map[id] = true;
    }
    set({ activeSpeakers: map });
  },
}));
