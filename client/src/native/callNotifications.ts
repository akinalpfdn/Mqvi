/**
 * P2PCall — native incoming-call bridge.
 *
 * iOS (ios/App/App/P2PCallPlugin.swift): PushKit VoIP token + CallKit.
 * Android (android/.../P2PCallPlugin.kt): ringing notifications and Telecom callbacks.
 *
 * The two platforms expose different methods; call them through the helpers below,
 * which route by platform and no-op on web/Electron.
 */

import { registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

import { getCapacitorPlatform } from "../utils/constants";

/**
 * How a call left CallKit, for the phone's call history. "local" is the user hanging up in the
 * app, sent to CallKit as an end action; the rest are reported with the matching reason.
 */
export type CallKitEndReason =
  | "local"
  | "remoteEnded"
  | "unanswered"
  | "answeredElsewhere"
  | "declinedElsewhere"
  | "failed";

export interface P2PCallPlugin {
  addListener(eventName: "redial", listener: () => void): Promise<PluginListenerHandle>;
  takeRedial(options: { account: string; server: string }): Promise<
    { status?: "unavailable" } | { status: "ready"; peer: string; video: boolean }
  >;
  /** Android: a question names its call and can ask for the camera too; `asked_for` is the call it was last asked for.
   *  iOS asks once ever, for the microphone alone. */
  microphoneAccess(options?: { request: boolean; call_id?: string; camera?: boolean }): Promise<{ status: "granted" | "prompt" | "denied"; asked_for?: string }>;
  openMicrophoneSettings(): Promise<void>;
  groupNames(options: { account: string; server: string; names: Record<string, string> }): Promise<void>;
  bindRing(options: { server?: string; registration?: string; account?: string }): Promise<void>;
  takeMediaReports(options: { account: string; server: string }): Promise<{
    reports: { event: string; code: number; occurred_at: number }[];
  }>;
  addListener(eventName: "mediaReportsReady", listener: (data: { event?: string; code?: number }) => void): Promise<PluginListenerHandle>;
  /** iOS. Current VoIP (PushKit) token, "" if not yet available. */
  getVoipToken(): Promise<{ token: string }>;
  /** iOS. Dismiss the CallKit UI when the call ends/declines in-app. */
  endCall(options: { call_id: string; reason?: CallKitEndReason }): Promise<void>;
  /** iOS. Mirror an in-app mute onto the system call screen. */
  setMuted(options: { call_id: string; muted: boolean }): Promise<void>;
  /** Android. Cancel the ringing incoming-call notification. */
  cancelIncomingCall(options: { call_id: string; overlay?: boolean; answering?: boolean }): Promise<void>;
  /** Android 14+ special access. Opening settings does not imply a grant. */
  fullScreenAccess(): Promise<{ supported: boolean; allowed: boolean }>;
  openFullScreenSettings(): Promise<void>;

  addListener(
    eventName: "voipToken",
    listener: (data: { token: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "callAnswered",
    listener: (data: { call_id: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "callEnded",
    listener: (data: { call_id: string }) => void,
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: "callReported",
    listener: (data: { call_id: string }) => void,
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: "callMuted",
    listener: (data: { call_id: string; muted: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

export const P2PCall = registerPlugin<P2PCallPlugin>("P2PCall");

/** A local socket answer also gets a cancel push. Keep its Telecom registration
 * until the authenticated room attaches, without consuming the notification grant. */
export function decideAndroidRing(callId: string, answering: boolean): void {
  if (getCapacitorPlatform() !== "android") return;
  void P2PCall.cancelIncomingCall({ call_id: callId, answering }).catch((err) =>
    console.error("[p2p] failed to update the ringing call:", err),
  );
}

/**
 * Stop the OS-level ring for a call this device is no longer taking — it was answered,
 * declined or ended on another of the user's devices. Called alongside the in-app
 * teardown; the server also sends a cancel push for devices with no live socket.
 */
export function dismissIncomingCallUI(callId: string, reason: CallKitEndReason = "remoteEnded"): void {
  const platform = getCapacitorPlatform();
  if (platform === "ios") {
    void P2PCall.endCall({ call_id: callId, reason }).catch((err) =>
      console.error("[p2p] failed to dismiss CallKit:", err),
    );
  } else if (platform === "android") {
    void P2PCall.cancelIncomingCall({ call_id: callId }).catch((err) =>
      console.error("[p2p] failed to cancel the call notification:", err),
    );
  }
}

/**
 * The in-app overlay is now on screen, so it owns the ring — silence the OS notification that
 * was posted while the app was backgrounded. Android only: on iOS the CallKit UI IS the ring
 * and must stay up until the user answers or declines.
 *
 * "The overlay is showing" is the real signal. Cancelling on Activity resume instead would fire
 * on a cold start, long before the WebView and the socket are up, and a call the user opened the
 * app from the launcher to answer would go silent with nothing on screen.
 */
export function silenceAndroidCallRing(callId: string): void {
  if (getCapacitorPlatform() !== "android") return;
  void P2PCall.cancelIncomingCall({ call_id: callId, overlay: true }).catch((err) =>
    console.error("[p2p] failed to cancel the call notification:", err),
  );
}

