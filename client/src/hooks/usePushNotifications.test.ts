import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DMChannelWithUser, User } from "../types";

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
    expect(useDMStore.getState().fetchChannels).toHaveBeenCalledOnce();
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
