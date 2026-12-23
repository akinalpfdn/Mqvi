import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DMChannelWithUser, DMMessage, User } from "../types";
import { ensureFreshToken } from "../api/client";
import * as dmApi from "../api/dm";
import { APP_RESUME_EVENT, initAppLifecycle } from "../utils/nativePlugins";
import { resetDMDeliveryReports } from "../stores/shared/dmDeliveryReports";

const lifecycle = vi.hoisted(() => new Map<string, (state: { isActive: boolean }) => Promise<void>>());
vi.mock("@capacitor/app", () => ({ App: {
  addListener: vi.fn(async (event, listener) => { lifecycle.set(event, listener); }),
} }));
vi.mock("../api/client", async load => ({
  ...await load<typeof import("../api/client")>(), ensureFreshToken: vi.fn(async () => {}),
}));

const push = vi.hoisted(() => ({
  ios: false, addListener: vi.fn(), requestPermissions: vi.fn(), register: vi.fn(), createChannel: vi.fn(),
}));
vi.mock("@capacitor/push-notifications", () => ({ PushNotifications: push }));
vi.mock("../utils/constants", async (load) => ({
  ...await load<typeof import("../utils/constants")>(),
  isCapacitor: () => true, getCapacitorPlatform: () => push.ios ? "ios" : "android",
}));
vi.mock("../utils/pushToken", () => ({ syncPushToken: vi.fn() }));

import { usePushNotifications } from "./usePushNotifications";
import { resyncOpenTabs } from "./ws/systemEventHandlers";
import { useAuthStore } from "../stores/authStore";
import { useGroupDMStore } from "../stores/groupDMStore";
import { useDMStore } from "../stores/dmStore";
import { useMobileStore } from "../stores/mobileStore";
import { useUIStore } from "../stores/uiStore";

const dm = { id: "new", other_user: { id: "peer", username: "Peer" } } as DMChannelWithUser;
const notification = (id: string) => ({
  notification: { title: "Untrusted title", data: { type: "dm", dm_channel_id: id, sender_id: "peer" } },
});
const listener = (name = "pushNotificationActionPerformed") =>
  push.addListener.mock.calls.find(([event]) => event === name)![1];
function active() {
  const ui = useUIStore.getState();
  const panel = ui.panels[ui.activePanelId];
  return panel.tabs.find((tab) => tab.id === panel.activeTabId);
}

beforeEach(() => {
  vi.resetAllMocks();
  push.ios = false;
  push.addListener.mockResolvedValue({ remove: vi.fn() });
  push.requestPermissions.mockResolvedValue({ receive: "granted" });
  useAuthStore.setState({ user: { id: "alice" } as User, isSessionConfirmed: true });
  useMobileStore.getState().showServer("server");
  useUIStore.setState(useUIStore.getInitialState());
  useUIStore.getState().setSingleConversation(true);
  useDMStore.setState({ ...useDMStore.getInitialState(), fetchChannels: vi.fn() });
});

describe("notification navigation", () => {
  it("opens a newly listed DM even if the same response retires the old tab", async () => {
    const old = { ...dm, id: "old" };
    vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
    vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({ success: true, data: { messages: [], has_more: false } });
    useMobileStore.getState().showRoot("chats");
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels, channels: [old], selectedDMId: old.id });
    useUIStore.getState().openTab(old.id, "dm", "Old");
    const hook = renderHook(usePushNotifications);
    try {
      listener()(notification(dm.id));
      await waitFor(() => expect(active()?.channelId).toBe(dm.id));
      expect(useDMStore.getState().selectedDMId).toBe(dm.id);
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
    }
  });

  it("joins the ongoing foreground reads when a tap arrives after the batch", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const paused = new Promise<void>(resolve => { finish = resolve; });
    const list = vi.spyOn(dmApi, "listDMChannels").mockImplementation(async () => {
      await paused;
      return { success: true, data: [dm] };
    });
    const page = vi.spyOn(dmApi, "getDMMessages").mockImplementation(async () => {
      await paused;
      return { success: true, data: { messages: [], has_more: false } };
    });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels, channels: [dm] });
    useUIStore.getState().openTab(dm.id, "dm", "Peer");
    const hook = renderHook(usePushNotifications);
    try {
      await act(async () => {
        window.dispatchEvent(new Event(APP_RESUME_EVENT));
        await vi.advanceTimersByTimeAsync(40);
        listener()(notification(dm.id));
        await vi.advanceTimersByTimeAsync(40);
        finish();
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(list).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledOnce();
    } finally {
      finish();
      hook.unmount();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("leaves Discover open when an earlier tap resolves", async () => {
    useMobileStore.getState().showRoot("servers");
    renderHook(usePushNotifications);
    listener()(notification(dm.id));
    useUIStore.getState().openDiscovery();
    useDMStore.setState({ channels: [dm] });
    expect(active()).toBeUndefined();
    expect(useMobileStore.getState().root).toBe("servers");
    await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
  });

  it("does not repeat a tap refresh after slow token renewal", async () => {
    vi.useFakeTimers();
    await initAppLifecycle();
    let finish!: () => void;
    vi.mocked(ensureFreshToken).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve("ok"); }));
    useDMStore.setState({ channels: [dm] });
    const hook = renderHook(usePushNotifications);
    try {
      await act(async () => {
        const resumed = lifecycle.get("appStateChange")!({ isActive: true });
        listener()(notification(dm.id));
        await vi.advanceTimersByTimeAsync(500);
        finish();
        await resumed;
        await vi.advanceTimersByTimeAsync(30);
      });
      expect(useDMStore.getState().fetchChannels).toHaveBeenCalledOnce();
    } finally {
      hook.unmount();
      vi.useRealTimers();
    }
  });

  it("shares a first mount started immediately after the tap with the delayed wake", async () => {
    vi.useFakeTimers();
    vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
    const page = vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({
      success: true, data: { messages: [], has_more: false },
    });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels, channels: [dm] });
    const hook = renderHook(usePushNotifications);
    try {
      await act(async () => {
        listener()(notification(dm.id));
        await useDMStore.getState().fetchMessages(dm.id);
        await vi.advanceTimersByTimeAsync(30);
      });
      expect(page).toHaveBeenCalledOnce();
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it.each(["during request", "during backoff"])("follows the winning list after supersession %s", async phase => {
    vi.useFakeTimers();
    let settle!: () => void;
    const paused = new Promise<void>(resolve => { settle = resolve; });
    const list = vi.spyOn(dmApi, "listDMChannels")
      .mockImplementationOnce(async () => { await paused; return { success: false, httpStatus: 503 }; })
      .mockResolvedValueOnce({ success: false, httpStatus: 503 })
      .mockResolvedValueOnce({ success: true, data: [dm] });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels });
    const hook = renderHook(usePushNotifications);
    try {
      await act(async () => {
        listener()(notification(dm.id));
        if (phase === "during backoff") settle();
        await vi.advanceTimersByTimeAsync(30);
        await useDMStore.getState().fetchChannels();
        settle();
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(list).toHaveBeenCalledTimes(3);
      expect(active()?.channelId).toBe(dm.id);
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it.each([false, true])("keeps a cold tap pending across unrelated inbox updates (prior read %s)", async isLoading => {
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels, isLoading });
    const hook = renderHook(usePushNotifications);
    try {
      listener()(notification(dm.id));
      useDMStore.setState({ channels: [{ ...dm, id: "unrelated" }], isLoading: false });
      await waitFor(() => expect(active()?.channelId).toBe(dm.id));
      expect(list).toHaveBeenCalledOnce();
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
    }
  });

  it.each(["group", "voice"] as const)("abandons an unresolved tap when the user opens a %s on the same screen", async type => {
    useMobileStore.getState().showRoot("chats");
    renderHook(usePushNotifications);
    listener()(notification(dm.id));
    useUIStore.getState().openTab("chosen", type, "Chosen");
    useDMStore.setState({ channels: [dm], isLoading: false });
    expect(active()?.channelId).toBe("chosen");
    await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
  });

  it.each(["ios", "android"])("skips brief interruptions but honors taps and longer absences on %s", async platform => {
    vi.useFakeTimers();
    push.ios = platform === "ios";
    await initAppLifecycle();
    useDMStore.setState({ channels: [dm] });
    const hook = renderHook(usePushNotifications);
    const active = lifecycle.get("appStateChange")!;
    const leave = async () => {
      await lifecycle.get("pause")?.({ isActive: false });
      await active({ isActive: false });
    };
    const back = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await active({ isActive: true });
      await vi.advanceTimersByTimeAsync(30);
    };
    const wsWake = vi.fn();
    window.addEventListener(APP_RESUME_EVENT, wsWake);
    try {
      await act(async () => { await leave(); await back(250); });
      expect(wsWake).toHaveBeenCalledOnce();
      expect(useDMStore.getState().fetchChannels).not.toHaveBeenCalled();
      listener()(notification(dm.id));
      await vi.advanceTimersByTimeAsync(30);
      expect(useDMStore.getState().fetchChannels).toHaveBeenCalledOnce();
      await leave();
      await back(2000);
      expect(useDMStore.getState().fetchChannels).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(APP_RESUME_EVENT, wsWake);
      hook.unmount();
      vi.useRealTimers();
    }
  });

  it.each(["tap then resume", "resume then tap", "tap, resume and ready", "ready then tap"])("shares a wake-up read for %s", async order => {
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
    const page = vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({
      success: true, data: { messages: [], has_more: false },
    });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels,
      channels: [dm], messagesByChannel: { [dm.id]: [] } });
    useUIStore.getState().openTab(dm.id, "dm", "Peer");
    const hook = renderHook(usePushNotifications);
    try {
      const resume = () => window.dispatchEvent(new Event(APP_RESUME_EVENT));
      await act(async () => {
        if (order.startsWith("ready")) {
          await Promise.all([useDMStore.getState().fetchChannels("ready"), resyncOpenTabs()]);
        }
        if (order === "resume then tap") resume();
        listener()(notification(dm.id));
        if (order !== "resume then tap") resume();
        if (order.endsWith("ready")) {
          await Promise.all([useDMStore.getState().fetchChannels("ready"), resyncOpenTabs()]);
        }
      });
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(list).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledOnce();
      await useDMStore.getState().fetchChannels("ready");
      await resyncOpenTabs();
      expect(list).toHaveBeenCalledTimes(2);
      expect(page).toHaveBeenCalledTimes(2);
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
    }
  });

  describe("a resume that finds the socket closed", () => {
    let open: boolean;
    let list: ReturnType<typeof vi.spyOn>;
    let page: ReturnType<typeof vi.spyOn>;
    const resume = () => window.dispatchEvent(new Event(APP_RESUME_EVENT));
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const ready = () => act(async () => {
      open = true;
      await Promise.all([useDMStore.getState().fetchChannels("ready"), resyncOpenTabs()]);
    });

    beforeEach(() => {
      vi.useFakeTimers();
      open = false;
      list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
      page = vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({ success: true, data: { messages: [], has_more: false } });
      useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels,
        channels: [dm], messagesByChannel: { [dm.id]: [] } });
      useUIStore.getState().openTab(dm.id, "dm", "Peer");
      const socketOpen = () => open;
      const hook = renderHook(() => usePushNotifications(socketOpen));
      return () => {
        hook.unmount();
        vi.restoreAllMocks();
        vi.useRealTimers();
      };
    });

    it("leaves the inbox and open DMs to the reconnect it triggers", async () => {
      resume();
      await wait(300);
      expect(list).not.toHaveBeenCalled();
      await ready();
      await wait(5000);
      expect(list).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledOnce();
    });

    it("recovers over HTTP when the reconnect is slow", async () => {
      resume();
      await wait(2100);
      expect(list).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledOnce();
    });

    it("does not make a tapped notification wait for the socket", async () => {
      resume();
      await wait(100);
      listener()(notification(dm.id));
      await wait(20);
      expect(list).toHaveBeenCalledOnce();
      await wait(5000);
      expect(list).toHaveBeenCalledOnce();
    });

    it("does not make a tap in the same frame wait either", async () => {
      resume();
      listener()(notification(dm.id));
      await wait(20);
      expect(list).toHaveBeenCalledOnce();
    });

    it("does not count an earlier ready for a second return to the app", async () => {
      resume();
      await wait(300);
      await ready();
      await wait(1200);
      resume();
      await wait(20);
      expect(list).toHaveBeenCalledTimes(2);
      expect(page).toHaveBeenCalledTimes(2);
    });

    it("stops waiting once the screen is gone", async () => {
      resume();
      await wait(100);
      act(() => useAuthStore.setState({ user: null }));
      await wait(5000);
      expect(list).not.toHaveBeenCalled();
    });
  });

  it("still refreshes an open DM when an ordinary list read starts with cached policy", async () => {
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [dm] });
    const page = vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({
      success: true, data: { messages: [], has_more: false },
    });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels,
      policyPending: true, channels: [dm], messagesByChannel: { [dm.id]: [] } });
    useUIStore.getState().openTab(dm.id, "dm", "Peer");
    const hook = renderHook(usePushNotifications);
    try {
      await act(async () => {
        await useDMStore.getState().fetchChannels();
        window.dispatchEvent(new Event(APP_RESUME_EVENT));
      });
      await waitFor(() => expect(page).toHaveBeenCalledOnce());
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
    }
  });

  it.each(["tap", "resume"])("recovers both the inbox and an already open DM on %s without socket ready", async (trigger) => {
    const first = { id: "a", dm_channel_id: dm.id, user_id: "alice", created_at: "2026-12-01T10:00:00Z", edited_at: null } as DMMessage;
    const missed = { ...first, id: "b", content: "new text", user_id: "peer", created_at: "2026-12-01T10:00:01Z" };
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: true, data: [{
      ...dm, last_message_at: missed.created_at,
      last_message: { id: missed.id, kind: "text", user_id: missed.user_id, content: missed.content, edited_at: null },
    }] });
    const page = vi.spyOn(dmApi, "getDMMessages").mockResolvedValue({
      success: true, data: { messages: [first, missed], has_more: false },
    });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels,
      channels: [dm], messagesByChannel: { [dm.id]: [first] } });
    useUIStore.getState().openTab(dm.id, "dm", "Peer");
    const hook = renderHook(usePushNotifications);
    try {
      if (trigger === "tap") listener()(notification(dm.id));
      else window.dispatchEvent(new Event(APP_RESUME_EVENT));
      await waitFor(() => expect(useDMStore.getState().channels[0].last_message?.id).toBe("b"));
      await waitFor(() => expect(useDMStore.getState().messagesByChannel[dm.id].map(m => m.id)).toEqual(["a", "b"]));
      hook.unmount();
      window.dispatchEvent(new Event(APP_RESUME_EVENT));
      expect(list).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledOnce();
    } finally {
      hook.unmount();
      resetDMDeliveryReports();
      vi.restoreAllMocks();
    }
  });

  it.each(["waiting", "navigated", "wrong sender", "logout"])("retries a failed inbox without stealing navigation (%s)", async (scenario) => {
    vi.useFakeTimers();
    const list = vi.spyOn(dmApi, "listDMChannels")
      .mockResolvedValueOnce({ success: false, httpStatus: 503 })
      .mockResolvedValueOnce({ success: true, data: [dm] });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels });
    const hook = renderHook(usePushNotifications);
    try {
      const action = notification(dm.id);
      if (scenario === "wrong sender") action.notification.data.sender_id = "other";
      await act(async () => listener()(action));
      await act(async () => { await vi.advanceTimersByTimeAsync(16); });
      expect(active()).toBeUndefined();
      if (scenario === "navigated") useMobileStore.getState().showRoot("friends");
      if (scenario === "logout") act(() => useAuthStore.setState({ user: null }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(active()?.channelId).toBe(scenario === "waiting" ? dm.id : undefined);
      expect(list).toHaveBeenCalledTimes(scenario === "logout" ? 1 : 2);
    } finally {
      hook.unmount();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("only opens a group notification after confirming the same membership", async () => {
    const select = vi.fn();
    const invalidate = vi.fn();
    const entry = { id: "g", name: "Group", revision: 1, membership_id: "current" };
    const group = useGroupDMStore;
    group.setState({ select, invalidate, supported: true, synced: false });
    const hook = renderHook(usePushNotifications);
    try {
      const tap = (membership: string) => listener()({
        notification: { data: { type: "group_dm", group_id: "g", membership_id: membership } },
      });
      tap("old");
      group.setState({ synced: true, entries: [entry] });
      expect(select).not.toHaveBeenCalled();
      tap("current");
      expect(select).not.toHaveBeenCalled();
      group.setState({ synced: true, entries: [entry] });
      expect(select).toHaveBeenCalledExactlyOnceWith({ id: "g", membership_id: "current" });
      expect(invalidate).toHaveBeenCalledTimes(2);
      expect(useMobileStore.getState().root).toBe("chats");
      await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
    } finally {
      hook.unmount();
      group.setState(group.getInitialState(), true);
    }
  });

  it("only enables the Android call prompt after permission for the confirmed account", async () => {
    let grant!: () => void;
    push.requestPermissions.mockReturnValueOnce(new Promise((resolve) => {
      grant = () => resolve({ receive: "granted" });
    })).mockResolvedValue({ receive: "denied" });
    const { result } = renderHook(usePushNotifications);
    await waitFor(() => expect(push.requestPermissions).toHaveBeenCalledOnce());
    expect(result.current).toBe(false);
    await act(async () => grant());
    expect(result.current).toBe(true);
    act(() => useAuthStore.setState({ user: { id: "other" } as User }));
    await waitFor(() => expect(push.requestPermissions).toHaveBeenCalledTimes(2));
    expect(result.current).toBe(false);
  });

  it("waits for a confirmed launch and the first DM list, then returns to Chats", async () => {
    useAuthStore.setState({ isSessionConfirmed: false });
    renderHook(usePushNotifications);
    expect(push.addListener).not.toHaveBeenCalled();
    act(() => { useAuthStore.setState({ isSessionConfirmed: true }); });
    listener()(notification("new"));
    expect(active()).toBeUndefined();
    await waitFor(() => expect(useDMStore.getState().fetchChannels).toHaveBeenCalledExactlyOnceWith("resume", expect.any(Number)));
    useDMStore.setState({ channels: [dm], isLoading: false });
    expect(active()).toMatchObject({ channelId: "new", label: "Peer" });
    useUIStore.getState().backFromMobileTab(active()!.id);
    expect(useMobileStore.getState()).toMatchObject({ root: "chats", serverPageId: null });
    await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
  });

  it("leaves a call in place for receipt, call replay and an obsolete DM tap", async () => {
    useUIStore.getState().openTab("voice", "voice", "Call");
    useDMStore.setState({ channels: [dm], isLoading: true });
    renderHook(usePushNotifications);
    listener("pushNotificationReceived")(notification("new"));
    listener()(notification("old"));
    useDMStore.setState({ isLoading: false });
    listener()({ notification: { data: { type: "call" } } });
    expect(active()?.channelId).toBe("voice");
    expect(useMobileStore.getState().serverPageId).toBe("server");
    listener()(notification("new"));
    expect(active()?.channelId).toBe("new");
    expect(Object.values(useUIStore.getState().panels).flatMap((p) => p.tabs).some((t) => t.type === "voice")).toBe(true);
    await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
  });

  it("cancels an old account's pending lookup and late listener", async () => {
    renderHook(usePushNotifications);
    const tap = listener();
    tap(notification("new"));
    act(() => { useAuthStore.setState({ user: { id: "bob" } as User }); });
    useDMStore.setState({ channels: [dm] });
    tap(notification("new"));
    expect(active()).toBeUndefined();
    expect(useDMStore.getState().selectedDMId).toBeNull();
    await waitFor(() => expect(push.register).toHaveBeenCalledOnce());
  });

  it("removes listeners resolving after unmount and never asks for permission", async () => {
    const remove = vi.fn();
    push.addListener.mockResolvedValue({ remove });
    renderHook(usePushNotifications).unmount();
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(4));
    expect(push.requestPermissions).not.toHaveBeenCalled();
  });

  it("ignores a late list response after a newer tap and respects denied permission", async () => {
    push.requestPermissions.mockResolvedValue({ receive: "denied" });
    useDMStore.setState({ channels: [dm], isLoading: true });
    renderHook(usePushNotifications);
    listener()(notification("old"));
    listener()(notification("new"));
    useDMStore.setState({ isLoading: false, channels: [dm, { ...dm, id: "old" }] });
    expect(active()?.channelId).toBe("new");
    await waitFor(() => expect(push.requestPermissions).toHaveBeenCalledOnce());
    expect(push.register).not.toHaveBeenCalled();
  });
});

it("allows CallKit preparation after iOS alert permission is denied", async () => {
  push.ios = true;
  push.requestPermissions.mockResolvedValue({ receive: "denied" });
  const { result } = renderHook(usePushNotifications);
  await waitFor(() => expect(result.current).toBe(true));
  expect(push.register).not.toHaveBeenCalled();
});
