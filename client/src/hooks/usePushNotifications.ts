/**
 * usePushNotifications — registers the device for FCM push notifications and wires
 * up notification channels, tap-to-navigate, and foreground handling.
 *
 * Capacitor (mobile) only; a no-op on web and Electron. Called once from AppLayout
 * while authenticated.
 */

import { reportMedia } from "../errorReporting";
import { useEffect, useState } from "react";
import { PushNotifications } from "@capacitor/push-notifications";
import type { PluginListenerHandle } from "@capacitor/core";

import { isCapacitor, getCapacitorPlatform } from "../utils/constants";
import { syncPushToken } from "../utils/pushToken";
import { useAuthStore } from "../stores/authStore";
import { authorDisplayName } from "../utils/deletedUser";
import { useGroupDMStore } from "../stores/groupDMStore";
import { useDMStore } from "../stores/dmStore";
import { useUIStore } from "../stores/uiStore";
import { useMobileStore } from "../stores/mobileStore";
import i18n from "../i18n";

// Android notification channel for DM/message pushes (id matches pkg/push androidConfig).
// The incoming-call channel ("incoming_call") is created natively by IncomingCallService,
// which owns its own looping ringtone + vibration — see android/.../IncomingCallService.kt.
async function ensureChannels(): Promise<void> {
  if (getCapacitorPlatform() !== "android") return;
  await PushNotifications.createChannel({
    id: "messages",
    name: i18n.t("notifChannels.messages"),
    description: i18n.t("notifChannels.messagesDesc"),
    importance: 4, // HIGH — heads-up banner
    visibility: 1, // PUBLIC
  });
}

/** Wait for the alert prompt to settle. PushKit calls are independent of alert permission. */
export function usePushNotifications(): boolean {
  const [readyFor, setReadyFor] = useState<string>();
  // The plugin retains the launch action until a listener attaches. Wait for /me
  // so an offline shell cannot authorize a notification for a previous account.
  const owner = useAuthStore((s) => s.isSessionConfirmed ? s.user?.id : undefined);
  useEffect(() => {
    if (!isCapacitor() || !owner) return;

    const handles: PluginListenerHandle[] = [];
    let cancelled = false;
    let stopWaiting: (() => void) | undefined;
    function current() {
      const auth = useAuthStore.getState();
      return !cancelled && auth.isSessionConfirmed && auth.user?.id === owner;
    }

    function tapped(data: Record<string, unknown>) {
      if (!current()) return;
      stopWaiting?.();
      // Calls are replayed by the socket. Receiving a DM without tapping it also
      // leaves the current screen alone.
      if (data.type === "group_dm") {
        const group = data.group_id;
        const membership = data.membership_id;
        if (typeof group !== "string" || typeof membership !== "string") return;
        // A notification can outlive a membership. Wait for a fresh roster
        // before opening anything, including after a cold start.
        stopWaiting = useGroupDMStore.subscribe((state) => {
          if (!state.synced) return;
          stopWaiting?.();
          if (!current() || !state.entries.some((e) => e.id === group && "membership_id" in e && e.membership_id === membership)) return;
          useMobileStore.getState().showRoot("chats");
          state.select({ id: group, membership_id: membership });
        });
        useGroupDMStore.getState().invalidate();
        return;
      }
      const id = data.dm_channel_id;
      if (data.type !== "dm" || typeof id !== "string" || !id) return;

      function open() {
        const dm = useDMStore.getState().channels.find((ch) => ch.id === id);
        if (!current() || !dm || (data.sender_id != null && data.sender_id !== dm.other_user.id)) return;
        useMobileStore.getState().showRoot("chats");
        useDMStore.getState().selectDM(dm.id);
        useUIStore.getState().openTab(dm.id, "dm", authorDisplayName(dm.other_user));
      }

      const list = useDMStore.getState();
      if (list.channels.some((ch) => ch.id === id)) return open();
      // First message or cold start. A socket ready can supersede the in-flight
      // list request, so wait for the store's winning response.
      stopWaiting = useDMStore.subscribe((state) => {
        if (state.isLoading) return;
        stopWaiting?.();
        if (!state.listFailed) open();
      });
      if (!list.isLoading) void list.fetchChannels();
    }

    async function listen(listener: Promise<PluginListenerHandle>) {
      const handle = await listener;
      if (current()) handles.push(handle);
      else await handle.remove();
    }

    async function setup(): Promise<void> {
      await Promise.all([
        listen(PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
          tapped(action.notification?.data ?? {});
        })),
        listen(PushNotifications.addListener("pushNotificationReceived", () => {})),
        listen(PushNotifications.addListener("registration", (token) => {
          if (current()) void syncPushToken(token.value).catch(() => {
            if (current()) reportMedia("voice.push.registration_failed");
          });
        })),
        listen(PushNotifications.addListener("registrationError", () => {
          if (current()) reportMedia("voice.push.registration_failed");
        })),
      ]);
      if (!current()) return;
      const perm = await PushNotifications.requestPermissions();
      if (!current()) return;
      if (getCapacitorPlatform() === "ios" || perm.receive === "granted") setReadyFor(owner);
      if (perm.receive !== "granted") return;
      await ensureChannels();
      if (current()) await PushNotifications.register();
    }

    void setup().catch(() => {
      if (!current()) return;
      if (getCapacitorPlatform() === "ios") setReadyFor(owner);
      reportMedia("voice.push.setup_failed");
    });

    return () => {
      cancelled = true;
      setReadyFor(undefined);
      stopWaiting?.();
      handles.forEach((h) => void h.remove());
    };
  }, [owner]);
  return !!owner && owner === readyFor;
}
