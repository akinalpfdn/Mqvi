/**
 * Capacitor native plugin wrappers.
 * These plugins are no-ops on web/Electron — only active on iOS/Android.
 */

import { registerPlugin } from "@capacitor/core";
import { App } from "@capacitor/app";
import { channelActivityKey } from "../native/channelActivity";
import { isCapacitor, getCapacitorPlatform, SERVER_URL } from "./constants";
import { handleBack } from "./backStack";
import { initKeyboardScroll } from "./keyboardScroll";
import { initIosKeyboardInset } from "./iosKeyboardInset";
import type { RemoteAudioGains } from "./remoteAudioGain";
import { ensureFreshToken } from "../api/client";
import type { NoiseReductionMode } from "../stores/slices/voiceSettingsSlice";

// ─── VoiceCallService Plugin ───

interface VoiceCallServicePlugin {
  start(): Promise<void>;
  stop(): Promise<void>;
}

const VoiceCallService = registerPlugin<VoiceCallServicePlugin>("VoiceCallService");

/**
 * Start background voice call mode.
 * - iOS: enables background mode (keeps WebView/WebRTC alive when backgrounded).
 * - Android: starts a foreground service with persistent notification.
 * - Web/Electron: no-op.
 */
// Channel voice and DM calls share the one mic foreground service. Track which subsystems hold
// it by name rather than a count: Set add/delete are idempotent, so a duplicate start, or a stop
// from a subsystem that never started it (channel voice's leave runs unconditionally), is a
// harmless no-op — it can't leak the service or tear it out from under the other subsystem.
type VoiceServiceHolder = "voice" | "p2p";
const voiceServiceHolders = new Set<VoiceServiceHolder>();

export async function startVoiceCallService(holder: VoiceServiceHolder = "voice"): Promise<void> {
  if (!isCapacitor()) return;
  const wasEmpty = voiceServiceHolders.size === 0;
  voiceServiceHolders.add(holder);
  if (!wasEmpty) return; // already running for another holder
  try {
    await VoiceCallService.start();
  } catch {
    // Best-effort: a mic foreground service can't be started from the background on Android 12+.
    // The call still works; it just may not survive backgrounding if accepted while backgrounded.
  }
}

/**
 * Stop background voice call mode.
 * Called when the user leaves a voice channel or a DM call ends.
 */
export async function stopVoiceCallService(holder: VoiceServiceHolder = "voice"): Promise<void> {
  if (!isCapacitor()) return;
  if (!voiceServiceHolders.delete(holder)) return; // this subsystem wasn't holding it
  if (voiceServiceHolders.size > 0) return; // another subsystem still needs it
  try {
    await VoiceCallService.stop();
  } catch {
    /* already stopped or never started */
  }
}

// ─── App Lifecycle ───

/**
 * Custom event dispatched when the app returns from background.
 * useWebSocket listens for this to trigger reconnect if needed.
 */
export const APP_RESUME_EVENT = "mqvi:app-resume";

/**
 * Initialize app lifecycle listeners for Capacitor (iOS/Android).
 * - On resume: refresh auth token + dispatch resume event for WS reconnect
 * - On Android: handle hardware back button
 *
 * Called once on app startup.
 */
export async function initAppLifecycle(): Promise<void> {
  if (!isCapacitor()) return;

  // Android may defer the inactive appStateChange until the WebView wakes.
  // Use the earlier pause signal there. iOS also goes inactive for overlays
  // without entering the background. Unknown durations must still refresh.
  let inactiveAt: number | undefined;
  const ios = getCapacitorPlatform() === "ios";
  if (!ios) await App.addListener("pause", () => { inactiveAt ??= Date.now(); });
  await App.addListener("appStateChange", async ({ isActive }) => {
    if (!isActive) {
      if (ios) inactiveAt ??= Date.now();
      return;
    }
    const resumedAt = performance.now();
    const inactiveMs = inactiveAt === undefined ? undefined : Date.now() - inactiveAt;
    inactiveAt = undefined;

    // App returned to foreground — refresh token and notify WS
    try {
      await ensureFreshToken();
    } catch {
      // Token refresh may fail if server is unreachable — WS reconnect will handle it
    }

    window.dispatchEvent(new CustomEvent(APP_RESUME_EVENT, { detail: { inactiveMs, resumedAt } }));
  });

  // Android hardware back button
  if (getCapacitorPlatform() === "android") {
    await App.addListener("backButton", ({ canGoBack }) => {
      // An open panel owns the gesture first. Without this a full-screen panel whose close
      // button sits under the status bar leaves no way out but killing the app.
      if (handleBack()) return;

      if (canGoBack) {
        window.history.back();
      } else {
        App.minimizeApp();
      }
    });
  }
}

// ─── Screen Share Plugin (iOS + Android) ───

/** The most a phone's share sends. The picture keeps the screen's shape: shortSide is its smaller side in px. */
export type NativeShareLimits = { shortSide: number; maxBitrate: number };

interface ScreenSharePluginInterface {
  /** callId ties the share to that call's own connection: it ends with it, the page awake or not. */
  start(opts: { url: string; token: string; callId?: string } & NativeShareLimits): Promise<{ started: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  isActive(): Promise<{ active: boolean; callId?: string }>;
  addListener(event: "screenShareStopped", handler: () => void): Promise<{ remove: () => void }>;
  /** iOS: a broadcast started from Control Center with no share asked for by the page. */
  addListener(event: "screenShareStartedBySystem", handler: () => void): Promise<{ remove: () => void }>;
}

const ScreenShareNative = registerPlugin<ScreenSharePluginInterface>("ScreenShare");

/**
 * Start native screen share via platform-specific API + LiveKit native SDK.
 * iOS: ReplayKit + LiveKit Swift SDK.
 * Android: MediaProjection + LiveKit Android SDK.
 * Both connect as a separate LiveKit room identity ("{userId}_ss").
 */
export async function startNativeScreenShare(url: string, token: string, limits: NativeShareLimits, callId?: string): Promise<boolean> {
  if (!isCapacitor()) return false;
  const result = await ScreenShareNative.start({ url, token, callId, ...limits });
  return result.started;
}

/**
 * Stop native screen share and disconnect the native LiveKit room.
 */
export async function stopNativeScreenShare(): Promise<void> {
  if (!isCapacitor()) return;
  await ScreenShareNative.stop();
}

/** Whether a share is live for this call: it outlives a reload of the page, as the call does. */
export async function isNativeCallShareActive(callId: string): Promise<boolean> {
  if (!isCapacitor()) return false;
  const result = await ScreenShareNative.isActive();
  return result.active && result.callId === callId;
}

/**
 * Listen for native screen share stopped externally.
 * iOS: user stops from Control Center. Android: system revokes MediaProjection.
 * Returns a cleanup function to remove the listener.
 */
export async function onNativeScreenShareStopped(handler: () => void): Promise<() => void> {
  if (!isCapacitor()) return () => {};
  const listener = await ScreenShareNative.addListener("screenShareStopped", handler);
  return () => listener.remove();
}

/**
 * Listen for a broadcast started from iOS Control Center while the page asked for no share: the page
 * starts one, and the plugin's start publishes the running broadcast. Never fires on Android.
 */
export async function onNativeScreenShareStartedBySystem(handler: () => void): Promise<() => void> {
  if (!isCapacitor()) return () => {};
  const listener = await ScreenShareNative.addListener("screenShareStartedBySystem", handler);
  return () => listener.remove();
}

// ─── Native Voice Plugin (iOS and Android) ───

export type NativeCameraState = {
  generation: number;
  localId: string;
  allowed: boolean;
  front: boolean;
  cameras: string[];
  ratios?: Record<string, number>;
  muted: string[];
  reconnecting: boolean;
  /** Lent to the photo screen: on for the user, and seen again when it comes back. Missing from older apps. */
  paused?: boolean;
};

type AudioRouteKind = "automatic" | "bluetooth" | "wired" | "earpiece" | "speaker" | "other";

/** Device IDs are opaque handles for the current native room, never browser device IDs. */
export type NativeAudioRoute = {
  generation: number;
  revision: number;
  status: "idle" | "waiting" | "active";
  devices: { id: string; kind: AudioRouteKind; name?: string; selectable: boolean }[];
  currentId: string | null;
  preferred: { kind: AudioRouteKind; id: string | null };
  pendingId: string | null;
};

interface NativeVoicePluginInterface {
  getAudioRouteState(): Promise<NativeAudioRoute>;
  selectAudioRoute(opts: { id: string; generation: number; revision: number }): Promise<NativeAudioRoute>;
  addListener(event: "nativeVoiceAudioRouteChanged", handler: (state: NativeAudioRoute) => void): Promise<{ remove: () => void }>;
  adoptableCall(opts: { server: string; instanceId: string }): Promise<import("../native/callRoom").AdoptableCall | { callId?: undefined }>;
  discardOrphanedCall(opts: { callId: string; instanceId?: string }): Promise<void>;
  getCameraState(): Promise<NativeCameraState | { generation?: undefined }>;
  /** automatic: a video call starting with it on, which does not ask again for a camera just refused. */
  changeCamera(opts: { generation: number; enabled: boolean; flip?: boolean; automatic?: boolean }): Promise<void>;
  setHiddenCameras(opts: { generation: number; userIds: string[] }): Promise<void>;
  setCameraLayout(opts: NativeScreenShareLayout): Promise<void>;
  hideCameras(): Promise<void>;
  /** Resolves needsImages when the app does not hold the images of that key yet. */
  setCameraEffect(opts: { key: string; kind: "none" | "blur" | "image"; landscape?: string; portrait?: string }): Promise<{ needsImages: boolean }>;
  /** The user's own camera, drawn on the preview layout and sent nowhere. */
  openCameraPreview(): Promise<void>;
  closeCameraPreview(): Promise<void>;
  setCameraPreviewLayout(opts: NativeScreenShareLayout): Promise<void>;
  /** The app has already turned a published camera off when the effect failed. */
  addListener(event: "nativeCameraEffect", handler: (data: { kind: "failed" | "previewFailed" } | { kind: "slow"; averageMs: number }) => void): Promise<{ remove: () => void }>;
  addListener(event: "nativeMediaReport", handler: (data: { event: string }) => void): Promise<{ remove: () => void }>;
  addListener(event: "nativeCameraState", handler: (state: NativeCameraState | { generation?: undefined }) => void): Promise<{ remove: () => void }>;
  addListener(event: "nativeDirectCall", handler: (data:
    | { kind: "adopt" | "ended" | "dropped" | "moved"; callId: string }
    | { kind: "audio"; callId: string; muted: boolean }
  ) => void): Promise<{ remove: () => void }>;
  /** e2eePassphrase decrypts the tracks published encrypted (the desktop's smooth shares). */
  connect(opts: { url: string; token: string; isMuted: boolean; isDeafened: boolean; e2eePassphrase?: string; moveKey?: string; activityKey?: string;
    callId?: string; instanceId?: string; serverUrl?: string; isCaller?: boolean; video?: boolean; peerName?: string;
    accountId?: string; peerId?: string;
    endKey?: string; keepAliveMs?: number; adoptFrom?: string;
    groupId?: string; rejoinKey?: string;
  }): Promise<{ connected: boolean }>;
  disconnect(opts?: { callId: string }): Promise<{ disconnected: boolean }>;
  setCallPreferences(opts: { muted: boolean; deafened: boolean }): Promise<void>;
  setMicEnabled(opts: { enabled: boolean; callId?: string }): Promise<{ micEnabled: boolean }>;
  setDeafened(opts: { deafened: boolean; callId?: string }): Promise<{ deafened: boolean }>;
  setRemoteVolumes(opts: RemoteAudioGains): Promise<void>;
  isConnected(): Promise<{ connected: boolean }>;
  /** Android only so far; the mic chain (voice/dsp/MicProcessor.kt) takes the page's voice settings. */
  setAudioProcessing(opts: NativeAudioProcessing): Promise<void>;
  /** Android only so far; the round trip to the media server in ms, absent until there is one. */
  getRtt(): Promise<{ rtt?: number | null }>;
  /** Receive these users' screen shares (video and audio) and no others. */
  setWatchedScreenShares(opts: { userIds: string[]; callId?: string }): Promise<void>;
  /** Where to draw each watched share over the web view, in CSS px of the page. */
  setScreenShareLayout(opts: NativeScreenShareLayout): Promise<void>;
  hideScreenShares(): Promise<void>;
  /** Every screen share published in the room now, watched or not. */
  getScreenShares(): Promise<{ shares: NativeScreenShare[] }>;
  /** The receiving end's counters for one watched share; null until it has frames. */
  getScreenShareStats(opts: { userId: string }): Promise<{ stats?: NativeReceiverStats | null }>;
  addListener(event: "nativeVoiceDisconnected", handler: (data: { error: string }) => void): Promise<{ remove: () => void }>;
  /** Everyone speaking now, this device included; sent whole on every change. */
  addListener(event: "nativeVoiceActiveSpeakers", handler: (data: { userIds: string[] }) => void): Promise<{ remove: () => void }>;
  /** Every screen share published in the room, sent whole on every change. */
  addListener(event: "nativeVoiceScreenShares", handler: (data: { shares: NativeScreenShare[] }) => void): Promise<{ remove: () => void }>;
  /** iOS only: the channel's name, for the call CallKit shows while in voice. */
  setCallName(opts: { name: string }): Promise<void>;
  /** iOS: the call was ended on the system call screen; the engine has left the room. */
  addListener(event: "nativeVoiceEndedBySystem", handler: () => void): Promise<{ remove: () => void }>;
  /** iOS: muted or unmuted on the system call screen; the engine's microphone already follows. */
  addListener(event: "nativeVoiceMutedBySystem", handler: (data: { muted: boolean; callId?: string }) => void): Promise<{ remove: () => void }>;
  /** The server moved this call and the engine followed it by itself: it is in the target's room now. */
  addListener(event: "nativeVoiceMoved", handler: (data: NativeVoiceMoved) => void): Promise<{ remove: () => void }>;
  /** The server moved this call and the engine could not join the target: the call is down. */
  addListener(event: "nativeVoiceMoveFailed", handler: (data: NativeVoiceMove & { error: string }) => void): Promise<{ remove: () => void }>;
}

/** A server move the native engine received in the old room; serverId and channelName are empty from a server that names none. */
export type NativeVoiceMove = { channelId: string; serverId: string; channelName: string; seq: number };

/** A followed move, with the target room's connection: the page keeps it as the call's. */
export type NativeVoiceMoved = NativeVoiceMove & { url: string; token: string; e2eePassphrase: string };

/** A screen share in the native room. `userId` is the sharer's, with a `{id}_ss` helper resolved. */
export type NativeScreenShare = { userId: string; identity: string; trackName: string };

type ScreenRect = { x: number; y: number; width: number; height: number } | null;

export type NativeScreenShareLayout = {
  clip: ScreenRect;
  /** Keyed by user id; null when the box has no size on screen. */
  shares: Record<string, ScreenRect>;
  /** With a radius, the round control inside the rectangle. */
  holes: (NonNullable<ScreenRect> & { radius?: number })[];
  cornerRadius: number;
};

/** Cumulative receiver counters (inbound-rtp), as getReceiverStats gives them on the web. */
export type NativeReceiverStats = {
  timestamp: number;
  framesDecoded?: number;
  bytesReceived?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesDropped?: number;
  mimeType?: string;
  decoderImplementation?: string;
};

export const NativeVoice = registerPlugin<NativeVoicePluginInterface>("NativeVoice");

/**
 * Whether channel voice runs in the native room (the mobile apps). In the WebView it stops with the
 * screen off: Android froze the page about a minute after it was hidden when no audio flowed, and
 * nothing played until the screen came back (measured, 2026-12-07); iOS had the same problem first.
 */
export function usesNativeVoice(): boolean {
  if (!isCapacitor()) return false;
  const platform = getCapacitorPlatform();
  return platform === "ios" || platform === "android";
}

/** Connect to LiveKit room natively (mobile). Audio works in background. */
export async function nativeVoiceConnect(
  url: string,
  token: string,
  isMuted: boolean,
  isDeafened: boolean,
  e2eePassphrase: string | null,
  /** The token response's move_key: the engine follows only the moves it authenticates. */
  moveKey: string | null,
): Promise<boolean> {
  if (!usesNativeVoice()) return false;
  const result = await NativeVoice.connect({
    url,
    token,
    isMuted,
    isDeafened,
    e2eePassphrase: e2eePassphrase ?? undefined,
    moveKey: moveKey ?? undefined,
    activityKey: channelActivityKey(),
    serverUrl: SERVER_URL,
  });
  return result.connected;
}

/** A native connect another connect or a server move replaced: that one is the call now. */
export function isNativeVoiceReplaced(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "replaced";
}

/** The native voice disconnect in flight, if any; settles whether it succeeds or not. */
let voiceReleased: Promise<void> = Promise.resolve();

/** Disconnect native voice. */
export async function nativeVoiceDisconnect(callId?: string): Promise<void> {
  if (!usesNativeVoice()) return;
  const done = callId ? NativeVoice.disconnect({ callId }) : NativeVoice.disconnect();
  voiceReleased = done.then(
    () => undefined,
    () => undefined,
  );
  await done;
}

/** Settles when a native voice disconnect in flight is done: LiveKit lets go of the session late. */
export function nativeVoiceReleased(): Promise<void> {
  return voiceReleased;
}

/** Set mic enabled/disabled on native voice. */
export async function nativeVoiceSetMic(enabled: boolean, callId?: string): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setMicEnabled({ enabled, callId });
}

/** Everyone's playout volume in the native room: the numbers VoiceStateManager gives the page's room. */
export async function nativeVoiceSetRemoteVolumes(gains: RemoteAudioGains): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setRemoteVolumes(gains);
}

/** The voice settings the native mic chain applies: the desktop app's processor settings. */
export type NativeAudioProcessing = { mode: NoiseReductionMode; sensitivity: number; inputVolume: number };

/**
 * Hands the voice settings to the native mic chain. Rejects where the plugin has no such method
 * (the iOS app, for now) with Capacitor's code "UNIMPLEMENTED".
 */
export async function nativeVoiceSetAudioProcessing(settings: NativeAudioProcessing): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setAudioProcessing(settings);
}

/**
 * The ping of the native room in ms, or null when it has none yet. Rejects where the plugin has no
 * such method (the iOS app, for now).
 */
export async function nativeVoiceRtt(): Promise<number | null> {
  if (!usesNativeVoice()) return null;
  const { rtt } = await NativeVoice.getRtt();
  return typeof rtt === "number" && rtt > 0 ? rtt : null;
}

/** Set deafened state on native voice. */
export async function nativeVoiceSetDeafened(deafened: boolean, callId?: string): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setDeafened({ deafened, callId });
}

/** Listen for who is speaking in the native room: the page has no LiveKit room of its own on iOS. */
export async function onNativeVoiceActiveSpeakers(handler: (userIds: string[]) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceActiveSpeakers", (data) => handler(data.userIds));
  return () => listener.remove();
}

/** Listen for unexpected native voice disconnect. */
export async function onNativeVoiceDisconnected(handler: (error: string) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceDisconnected", (data) => handler(data.error));
  return () => listener.remove();
}

/** iOS: names the call CallKit shows for channel voice. */
export async function nativeVoiceSetCallName(name: string): Promise<void> {
  if (!usesNativeVoice() || getCapacitorPlatform() !== "ios") return;
  await NativeVoice.setCallName({ name });
}

/** iOS: the call was ended on the system call screen (lock screen, an incoming call's End & Accept). */
export async function onNativeVoiceEndedBySystem(handler: () => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceEndedBySystem", handler);
  return () => listener.remove();
}

/** iOS: muted or unmuted on the system call screen. */
export async function onNativeVoiceMutedBySystem(handler: (muted: boolean, callId?: string) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceMutedBySystem", (data) => handler(data.muted, data.callId));
  return () => listener.remove();
}

/** Listen for the native engine following a server move by itself. */
export async function onNativeVoiceMoved(handler: (move: NativeVoiceMoved) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceMoved", handler);
  return () => listener.remove();
}

/** Listen for the native engine failing to follow a server move. */
export async function onNativeVoiceMoveFailed(handler: (move: NativeVoiceMove) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  const listener = await NativeVoice.addListener("nativeVoiceMoveFailed", (data) => {
    console.warn("[NativeVoice] move not followed:", data.error);
    handler(data);
  });
  return () => listener.remove();
}

/** Tells the native room which users' screen shares to receive. */
export async function nativeVoiceSetWatchedScreenShares(userIds: string[], callId?: string): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setWatchedScreenShares({ userIds, callId });
}

export async function nativeVoiceSetScreenShareLayout(layout: NativeScreenShareLayout): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.setScreenShareLayout(layout);
}

export async function nativeVoiceHideScreenShares(): Promise<void> {
  if (!usesNativeVoice()) return;
  await NativeVoice.hideScreenShares();
}

export async function nativeVoiceScreenShareStats(userId: string): Promise<NativeReceiverStats | null> {
  if (!usesNativeVoice()) return null;
  const { stats } = await NativeVoice.getScreenShareStats({ userId });
  return stats ?? null;
}

/**
 * Follows the screen shares published in the native room: the current list first, then every
 * change. Events are not retained, so the list is read once the listener is in place.
 */
export async function onNativeVoiceScreenShares(handler: (shares: NativeScreenShare[]) => void): Promise<() => void> {
  if (!usesNativeVoice()) return () => {};
  let latest = false;
  const listener = await NativeVoice.addListener("nativeVoiceScreenShares", (data) => {
    latest = true;
    handler(data.shares);
  });
  try {
    const { shares } = await NativeVoice.getScreenShares();
    // An event that arrived while the read was in flight is newer than the read.
    if (!latest) handler(shares);
  } catch (err) {
    void listener.remove();
    throw err;
  }
  return () => listener.remove();
}

/**
 * Stop everything native a voice session started: the iOS native room and the
 * mobile foreground service. Web tears its room down via connect=false; every
 * path that clears voice state (leave, kick, AFK, replaced) must call this.
 */
export function stopNativeVoiceSession(callId?: string): void {
  if (usesNativeVoice()) void nativeVoiceDisconnect(callId);
  void stopVoiceCallService();
}

// ─── Status Bar & Keyboard ───

/**
 * Configure insets and keyboard behavior for mobile. The palette owns system bar colors.
 * Called once on app startup.
 */
export async function configureMobileUI(): Promise<void> {
  if (!isCapacitor()) return;
  document.documentElement.classList.add("native-mobile");

  // Safe area insets are handled by:
  // - Android: MainActivity.java injects --safe-area-inset-* CSS vars via WindowInsets
  // - iOS: CSS env(safe-area-inset-*) works natively in WKWebView
  // - CSS: #root uses padding-top/bottom with var(--safe-area-inset-*, env(..., 0px))

  const platform = getCapacitorPlatform();
  if (platform === "ios") await initIosKeyboardInset();
  if (platform === "android" || platform === "ios") {
    await initKeyboardScroll(platform);
  }

  // An app screen, not a document: pinch zoom and iOS's zoom-on-focus only break the layout.
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute("content", "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover");
}
