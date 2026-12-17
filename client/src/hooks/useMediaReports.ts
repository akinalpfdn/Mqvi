import { useEffect } from "react";
import { App } from "@capacitor/app";
import { getAccessToken } from "../api/client";
import { reportMedia } from "../errorReporting";
import { P2PCall } from "../native/callNotifications";
import { getCapacitorPlatform, SERVER_URL } from "../utils/constants";
import { isMediaEvent } from "../utils/mediaEvents";
import { NativeVoice } from "../utils/nativePlugins";
import { sessionClaims } from "../utils/sessionClaims";
import { useAuthStore } from "../stores/authStore";

/** Independent of the call screen. PushKit can run before the page, even on a cold launch. */
export function useMediaReports() {
  const account = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    const platform = getCapacitorPlatform();
    if (!account || (platform !== "ios" && platform !== "android")) return;
    const server = SERVER_URL;
    let disposed = false;
    const current = () => !disposed && server === SERVER_URL && sessionClaims(getAccessToken())?.user_id === account;
    const pending: Promise<{ remove: () => void }>[] = [];
    const read = () => {
      if (document.hidden || !current()) return;
      void P2PCall.takeMediaReports({ account, server }).then(({ reports }) => {
        if (!current()) return;
        for (const item of reports) {
          if (isMediaEvent(item.event)) reportMedia(item.event, item);
        }
      }).catch(() => {}); // Older shells have no buffer.
    };
    if (platform === "ios") {
      pending.push(P2PCall.addListener("mediaReportsReady", ({ event, code }) => {
        if (!event) read();
        else if (current() && isMediaEvent(event)) reportMedia(event, { code });
      }));
      document.addEventListener("visibilitychange", read);
      pending.push(App.addListener("appStateChange", ({ isActive }) => { if (isActive) read(); }));
      // Let the listener attach first. A StrictMode cleanup can invalidate this effect.
      void pending[0].then(read).catch(() => {});
    } else {
      pending.push(NativeVoice.addListener("nativeMediaReport", ({ event }) => {
        if (current() && isMediaEvent(event)) reportMedia(event);
      }));
    }
    for (const listener of pending) void listener.catch(() => {});
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", read);
      for (const listener of pending) void listener.then((handle) => handle.remove()).catch(() => {});
    };
  }, [account]);
}
