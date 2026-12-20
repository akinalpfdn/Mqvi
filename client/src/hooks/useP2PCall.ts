/** Manage the DM call tab, room admission and ring timeout once per app. */

import { useEffect, useRef } from "react";
import i18n from "i18next";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useAuthStore } from "../stores/authStore";
import { useToastStore } from "../stores/toastStore";
import { useUIStore } from "../stores/uiStore";
import { startRingback } from "../utils/sounds";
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

  // Stop synchronously on an answer, cancellation or replacement, even if
  // React batches both call transitions into the same render.
  useEffect(() => {
    let ringing: string | undefined;
    let stop: (() => void) | undefined;
    function sync() {
      const call = useP2PCallStore.getState().activeCall;
      const id = call?.status === "ringing" && call.caller_id === useAuthStore.getState().user?.id
        ? call.id : undefined;
      if (ringing === id) return;
      ringing = id;
      stop?.();
      stop = id ? startRingback() : undefined;
    }
    const calls = useP2PCallStore.subscribe(sync);
    const account = useAuthStore.subscribe(sync);
    sync();
    return () => { calls(); account(); stop?.(); };
  }, []);

  // Join the room when a ringing call becomes active.
  useEffect(() => {
    const unsubscribe = useP2PCallStore.subscribe((state, prev) => {
      const userId = useAuthStore.getState().user?.id;
      if (!userId) return;

      if (
        state.activeCall?.status === "active" &&
        !state.activeCall.group && prev.activeCall?.status === "ringing" &&
        !state._adopted?.instanceId
      ) {
        void state.joinCallRoom();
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
        }, state.activeCall.group ? 36_000 : OUTGOING_CALL_TIMEOUT);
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
