/**
 * useP2PCall — P2P call lifecycle management hook.
 *
 * Singleton — must be mounted in AppLayout (like useWebSocket).
 * Responsibilities:
 * 1. Start WebRTC when call is accepted
 * 2. Manage voice channel conflict (leave voice when P2P starts)
 * 3. Open/close P2P UI tab
 * 4. Incoming call timeout (30s auto-decline)
 * 5. Caller/receiver role routing
 */

import { useEffect, useRef } from "react";
import i18n from "i18next";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useAuthStore } from "../stores/authStore";
import { useToastStore } from "../stores/toastStore";
import { useUIStore } from "../stores/uiStore";
import type { P2PCall } from "../types";

const OUTGOING_CALL_TIMEOUT = 30_000;

/**
 * The call's tab opens for the caller at once and for the receiver once they answer. Opened while it
 * rang, the receiver's tab showed the caller's "<name> calling…" screen; the incoming-call overlay used
 * to cover it, and on iOS, where CallKit alone rings a call it handles, nothing did (2026-12-12).
 */
export function callTabOpens(call: Pick<P2PCall, "caller_id" | "status">, userId: string | undefined): boolean {
  return call.status === "active" || (call.status === "ringing" && call.caller_id === userId);
}

export function useP2PCall() {
  const outgoingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevActiveCallRef = useRef<string | null>(null);

  // ─── Effect: Start WebRTC when call transitions to active ───
  useEffect(() => {
    const unsubscribe = useP2PCallStore.subscribe((state, prev) => {
      const userId = useAuthStore.getState().user?.id;
      if (!userId) return;

      if (
        state.activeCall?.status === "active" &&
        prev.activeCall?.status === "ringing" &&
        !state._adopted?.instanceId
      ) {
        // startWebRTC leaves channel voice itself: the audio session cannot be shared.
        state.startWebRTC(state.activeCall.caller_id === userId);
      }
    });

    return () => unsubscribe();
  }, []);

  // ─── Effect: Open/close UI tab on activeCall change ───
  useEffect(() => {
    function syncTab() {
      const { activeCall: call } = useP2PCallStore.getState();
      const userId = useAuthStore.getState().user?.id;
      const next = call && userId && callTabOpens(call, userId) ? call : null;
      const prevId = prevActiveCallRef.current;
      if (prevId === (next?.id ?? null)) return;
      prevActiveCallRef.current = next?.id ?? null;

      // A replacement may arrive without an intermediate empty state. Only
      // retire our own tab, and never focus a minimized call on a remount.
      const ui = useUIStore.getState();
      if (next && !Object.values(ui.panels).some((p) =>
        p.tabs.some((tab) => tab.type === "p2p" && tab.channelId === next.id))) {
        const name = next.caller_id === userId
          ? next.receiver_display_name ?? next.receiver_username
          : next.caller_display_name ?? next.caller_username;
        ui.openTab(next.id, "p2p", name);
      }
      if (prevId) {
        for (const panel of Object.values(useUIStore.getState().panels)) {
          const old = panel.tabs.find((tab) => tab.type === "p2p" && tab.channelId === prevId);
          if (old) ui.closeTab(panel.id, old.id);
        }
      }
    }
    syncTab();
    const unsubscribe = useP2PCallStore.subscribe(syncTab);
    const unsubscribeUser = useAuthStore.subscribe((s, prev) => {
      if (s.user?.id !== prev.user?.id) syncTab();
    });
    return () => { unsubscribe(); unsubscribeUser(); };
  }, []);

  // ─── Effect: Route caller/receiver on call initiate ───
  useEffect(() => {
    const unsubscribe = useP2PCallStore.subscribe((state, prev) => {
      const userId = useAuthStore.getState().user?.id;
      if (!userId) return;

      if (state.activeCall && !prev.activeCall && state.activeCall.status === "ringing") {
        const call = state.activeCall;

        if (call.caller_id === userId) {
          useP2PCallStore.setState({ incomingCall: null });
        }
      }
    });

    return () => unsubscribe();
  }, []);

  // ─── Effect: Outgoing call timeout (30s, same as incoming) ───
  useEffect(() => {
    const unsubscribe = useP2PCallStore.subscribe((state, prev) => {
      const userId = useAuthStore.getState().user?.id;
      if (!userId) return;

      const isNewOutgoing =
        state.activeCall?.status === "ringing" &&
        state.activeCall.caller_id === userId &&
        (!prev.activeCall || prev.activeCall.id !== state.activeCall.id);

      if (isNewOutgoing && state.activeCall) {
        if (outgoingTimeoutRef.current) clearTimeout(outgoingTimeoutRef.current);

        const outgoingId = state.activeCall.id;
        outgoingTimeoutRef.current = setTimeout(() => {
          const current = useP2PCallStore.getState();
          if (current.activeCall?.id === outgoingId && current.activeCall.status === "ringing") {
            useToastStore.getState().addToast("info", i18n.t("common:callNoAnswer"));
            current.endCall();
          }
        }, OUTGOING_CALL_TIMEOUT);
      }

      // Clear timeout when call is no longer ringing (accepted, ended, or cleaned up)
      const wasRinging = prev.activeCall?.status === "ringing" && prev.activeCall.caller_id === userId;
      const noLongerRinging = !state.activeCall || state.activeCall.status !== "ringing";
      if (wasRinging && noLongerRinging && outgoingTimeoutRef.current) {
        clearTimeout(outgoingTimeoutRef.current);
        outgoingTimeoutRef.current = null;
      }
    });

    return () => {
      unsubscribe();
      if (outgoingTimeoutRef.current) clearTimeout(outgoingTimeoutRef.current);
    };
  }, []);
}
