/**
 * useCallKit — wires the native iOS PushKit/CallKit bridge (P2PCall plugin) to the app:
 * registers the VoIP token, accepts/declines calls from the CallKit UI, and dismisses
 * CallKit when a CallKit-originated call ends in-app. iOS (Capacitor) only; a no-op
 * everywhere else.
 *
 * A CallKit answer is held until the call goes active: the accept may be lost on a socket iOS
 * killed while the phone was locked, and the call may not be in the store yet on a cold launch.
 * Every delivery of the call (the server re-sends a ringing call on connect) accepts it again.
 * A TTL keeps a call that never arrives from leaving it stuck.
 */

import { reportMedia } from "../errorReporting";
import { useEffect } from "react";
import type { PluginListenerHandle } from "@capacitor/core";

import { App } from "@capacitor/app";

import { getCapacitorPlatform } from "../utils/constants";
import { syncVoipToken } from "../utils/pushToken";
import { P2PCall } from "../native/callNotifications";
import { syncGroupCall } from "../stores/groupCalls";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useAuthStore } from "../stores/authStore";

// Just past the ring budget — after that the call is gone and a late answer means nothing.
const PENDING_ACCEPT_TTL = 35_000;

export function useCallKit(): void {
  useEffect(() => {
    if (getCapacitorPlatform() !== "ios") return;

    const handles: PluginListenerHandle[] = [];
    // call_ids answered from the CallKit screen. These stay live in CallKit for the whole
    // call and are only dismissed once they clear in-app.
    const callKitCalls = new Set<string>();
    // Every incoming call id seen on this device. The VoIP push reports the call to CallKit
    // even while the app is foreground, so answering or declining inside the app leaves that
    // screen up unless we take it down: the server excludes the device that acted from the
    // cancel push. Outgoing calls never enter this set, and must never be dismissed.
    const reportedCalls = new Set<string>();
    let pendingAccept: string | null = null;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;
    let lastCallId: string | null = null;
    // The CallKit-rung call once it has shown up as incoming; its flag clears when it leaves.
    let systemRingSeen: string | null = null;
    // Muted on the CallKit screen before the call reached the store; applied when it does.
    const pendingMutes = new Map<string, boolean>();

    function clearPending(): void {
      pendingAccept = null;
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    }


    function setPending(callId: string): void {
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingAccept = callId;
      pendingTimer = setTimeout(() => {
        pendingAccept = null;
        pendingTimer = null;
      }, PENDING_ACCEPT_TTL);
    }

    let disposed = false;
    let tokenVersion = 0;
    let tokenDeadline: ReturnType<typeof setTimeout> | undefined;
    function listen(pending: Promise<PluginListenerHandle>) {
      void pending.then((handle) => {
        if (disposed) return handle.remove();
        handles.push(handle);
      }).catch(() => reportMedia("callkit.listener.failed"));
    }

    // Never gate answer/end listeners on a token read. A later PushKit rotation
    // supersedes an in-flight snapshot, even on a cold start.
    function register(token: string) {
      if (disposed) return;
      void syncVoipToken(token).catch(() => reportMedia("callkit.voip.registration_failed"));
    }
    function refreshToken() {
      const version = ++tokenVersion;
      clearTimeout(tokenDeadline);
      // An empty snapshot on launch is normal while PushKit obtains the token.
      tokenDeadline = setTimeout(() => {
        if (!disposed && version === tokenVersion && !document.hidden) reportMedia("callkit.token.missing");
      }, 30_000);
      void P2PCall.getVoipToken().then(({ token }) => {
        if (!token || disposed || version !== tokenVersion) return;
        clearTimeout(tokenDeadline);
        register(token);
      }).catch(() => {
        if (disposed || version !== tokenVersion) return;
        clearTimeout(tokenDeadline);
        reportMedia("callkit.token.read_failed");
      });
    }
    listen(P2PCall.addListener("voipToken", ({ token }) => {
      clearTimeout(tokenDeadline);
      tokenVersion++;
      register(token);
    }));
    refreshToken();
    listen(App.addListener("appStateChange", ({ isActive }) => {
      if (disposed || !isActive) return;
      refreshToken();
      // A native hangup can outlive a suspended page without a socket reconnect.
      const { activeCall, _sendWS } = useP2PCallStore.getState();
      if (activeCall?.group) syncGroupCall("");
      else if (activeCall?.status === "active") _sendWS?.("p2p_call_resume", { call_id: activeCall.id });
    }));
    listen(P2PCall.addListener("callAnswered", ({ call_id }) => {
      if (disposed) return;
      callKitCalls.add(call_id);
      setPending(call_id);
      const store = useP2PCallStore.getState();
      if (store.incomingCall?.id === call_id) store.acceptCall(call_id);
    }));
    listen(P2PCall.addListener("callReported", ({ call_id }) => {
      if (disposed) return;
      // CallKit is ringing this one; the in-app overlay must not ring on top of it.
      reportedCalls.add(call_id);
      useP2PCallStore.setState({ systemRingingCallId: call_id });
    }));
    listen(P2PCall.addListener("callMuted", ({ call_id, muted }) => {
      if (disposed) return;
      const store = useP2PCallStore.getState();
      if (store.activeCall?.id !== call_id) {
        pendingMutes.set(call_id, muted);
        return;
      }
      if (store.isMuted !== muted) store.toggleMute();
    }));
    listen(P2PCall.addListener("callEnded", ({ call_id }) => {
      if (disposed) return;
      // CallKit already ended it natively — nothing left to dismiss.
      callKitCalls.delete(call_id);
      reportedCalls.delete(call_id);
      pendingMutes.delete(call_id);
      if (pendingAccept === call_id) clearPending();
      const store = useP2PCallStore.getState();
      if (store.systemRingingCallId === call_id) {
        useP2PCallStore.setState({ systemRingingCallId: null });
      }
      if (store.incomingCall?.id === call_id) store.declineCall(call_id);
      else if (store.activeCall?.id === call_id) store.endCall();
      else if (store._adoptCandidate?.callId === call_id) store.abandonAdoption();
      else store.declineUnseenCall(call_id); // app launched by the push, call not here yet
    }));

    const unsubscribe = useP2PCallStore.subscribe((state, prev) => {
      const incomingId = state.incomingCall?.id ?? null;
      const active = state.activeCall;
      const currentId = active?.id ?? incomingId;

      if (pendingAccept && active?.id === pendingAccept && active.status === "active") {
        clearPending();
      } else if (pendingAccept && lastCallId === pendingAccept && currentId === null) {
        clearPending();
      } else if (pendingAccept && state.incomingCall?.id === pendingAccept && state.incomingCall !== prev.incomingCall) {
        state.acceptCall(pendingAccept);
      }

      if (active && pendingMutes.has(active.id)) {
        const muted = pendingMutes.get(active.id);
        pendingMutes.delete(active.id);
        if (state.isMuted !== muted) state.toggleMute();
      }

      // A call taken over from a reloaded page: this page never saw it reach the system screen.
      if (active && state._adopted?.callId === active.id && state._adopted.inCallKit) {
        callKitCalls.add(active.id);
      }

      // Only a call we are RECEIVING was reported to CallKit. handleCallInitiate mirrors the
      // event into incomingCall for the caller too, so the field alone does not say which side
      // this device is on — dismissing an outgoing call's screen would take down a call the
      // system never showed.
      const myId = useAuthStore.getState().user?.id;
      if (incomingId && state.incomingCall?.receiver_id === myId) {
        reportedCalls.add(incomingId);
      }

      // Cleared once the rung call has come and gone. The push can arrive before the WS event,
      // so an incoming call not there yet must not clear it, or the in-app ring plays over CallKit.
      const ringing = state.systemRingingCallId;
      if (ringing && incomingId === ringing) systemRingSeen = ringing;
      else if (ringing && systemRingSeen === ringing) {
        systemRingSeen = null;
        useP2PCallStore.setState({ systemRingingCallId: null });
      }

      // An in-app answer also uses CallKit. NativeVoice completes the pending
      // system answer, or starts a new system call when no push was delivered.
      if (active?.status === "active" && reportedCalls.has(active.id)) {
        callKitCalls.add(active.id);
      }

      // Cleared in-app (declined, ended, timed out): take down whatever CallKit still holds.
      if (lastCallId && currentId === null && (callKitCalls.has(lastCallId) || reportedCalls.has(lastCallId))) {
        const id = lastCallId;
        callKitCalls.delete(id);
        reportedCalls.delete(id);
        // Ends from the peer or another device already went out with their own reason.
        const how = state._localEnd?.callId === id ? state._localEnd.how : null;
        const reason = how === "failed" ? "failed" : how ? "local" : "remoteEnded";
        void P2PCall.endCall({ call_id: id, reason }).catch(() => reportMedia("callkit.end.failed"));
      }
      lastCallId = currentId;
    });

    // Mirror in-app mutes to the CallKit screen; native skips a call it is not showing and repeats.
    const unsubscribeMute = useP2PCallStore.subscribe((state, prev) => {
      if (state.isMuted === prev.isMuted || !state.activeCall) return;
      void P2PCall.setMuted({ call_id: state.activeCall.id, muted: state.isMuted }).catch(() =>
        reportMedia("callkit.mute.failed"),
      );
    });

    return () => {
      disposed = true;
      clearTimeout(tokenDeadline);
      clearPending();
      pendingMutes.clear();
      handles.forEach((h) => void h.remove());
      unsubscribe();
      unsubscribeMute();
    };
  }, []);
}
