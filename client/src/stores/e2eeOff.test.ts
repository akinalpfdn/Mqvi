/**
 * Message encryption is switched off until MLS replaces it: no device gets keys on its own, and a
 * device without keys has to work like any other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../crypto/deviceManager", () => ({
  getLocalDeviceId: vi.fn(async () => "device-1"),
  registerNewDevice: vi.fn(async () => "new-device"),
  adoptRestoredKeys: vi.fn(),
  refreshPreKeys: vi.fn(async () => {}),
  reRegisterDevice: vi.fn(async () => {}),
}));
vi.mock("../crypto/keyBackup", () => ({ createBackup: vi.fn(), openBackup: vi.fn() }));
vi.mock("../crypto/keyStorage", () => ({
  hasLocalKeys: vi.fn(async () => false),
  getRegistrationData: vi.fn(async () => ({ userId: "me", registrationId: 1 })),
  clearAllE2EEData: vi.fn(async () => {}),
  getCachedDecryptedMessage: vi.fn(async () => null),
  cacheDecryptedMessages: vi.fn(async () => {}),
}));
vi.mock("../api/e2ee", () => ({
  listMyDevices: vi.fn(async () => ({ success: true, data: [] })),
  listUserDevices: vi.fn(),
  removeDevice: vi.fn(),
  uploadKeyBackup: vi.fn(),
  downloadKeyBackup: vi.fn(async () => ({ success: true, data: { encrypted_data: "x" } })),
}));
vi.mock("../api/dm", () => ({
  getDMMessages: vi.fn(), listDMChannels: vi.fn(async () => ({ success: false })),
  markDMRead: vi.fn(async () => ({ success: true })), markDMDelivered: vi.fn(async () => ({ success: true })),
}));
vi.mock("../api/messages", () => ({ getMessages: vi.fn() }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import * as deviceManager from "../crypto/deviceManager";
import * as keyStorage from "../crypto/keyStorage";
import * as e2eeApi from "../api/e2ee";
import * as dmApi from "../api/dm";
import * as messageApi from "../api/messages";
import { handleSystemEvent } from "../hooks/ws/systemEventHandlers";
import type { DMMessage, Message } from "../types";
import { canEncrypt, useE2EEStore } from "./e2eeStore";
import { useDMStore } from "./dmStore";
import { useMessageStore } from "./messageStore";
import { useServerStore } from "./serverStore";
import { useUIStore } from "./uiStore";

const row = (id: string, over: object = {}) => ({
  id, user_id: "them", content: "text " + id, encryption_version: 0, created_at: `2026-12-01 10:00:0${id.slice(-1)}`, ...over,
});
const sealed = (id: string, over: object = {}) =>
  row(id, { content: null, encryption_version: 1, ciphertext: "CIPHER " + id, sender_device_id: "d", ...over });

/** The same conversation as a DM and as a channel: both paths carry the rule on their own. */
const surfaces = [
  {
    name: "DM",
    hold: (rows: object[]) => useDMStore.setState({ messagesByChannel: { c: rows as DMMessage[] } }),
    hydrate: (rows: object[]) => useDMStore.getState().hydrateConversation("c", rows as DMMessage[], false),
    serve: (rows: object[]) => vi.mocked(dmApi.getDMMessages).mockResolvedValue(
      { success: true, data: { messages: rows as DMMessage[], has_more: false } }),
    resync: () => useDMStore.getState().resyncChannel("c"),
    held: () => useDMStore.getState().messagesByChannel.c,
    tab: "dm" as const,
  },
  {
    name: "channel",
    hold: (rows: object[]) => useMessageStore.setState({ messagesByChannel: { c: rows as Message[] } }),
    hydrate: (rows: object[]) => useMessageStore.getState().hydrateConversation("c", rows as Message[], false),
    serve: (rows: object[]) => vi.mocked(messageApi.getMessages).mockResolvedValue(
      { success: true, data: { messages: rows as Message[], has_more: false } }),
    resync: () => useMessageStore.getState().resyncChannel("c", "s"),
    held: () => useMessageStore.getState().messagesByChannel.c,
    tab: "text" as const,
  },
];

function expectNoKeyRequests() {
  for (const call of Object.values(e2eeApi)) expect(call).not.toHaveBeenCalled();
  expect(deviceManager.registerNewDevice).not.toHaveBeenCalled();
  expect(deviceManager.reRegisterDevice).not.toHaveBeenCalled();
  expect(deviceManager.refreshPreKeys).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(keyStorage.hasLocalKeys).mockResolvedValue(false);
  vi.mocked(keyStorage.getRegistrationData).mockResolvedValue({ userId: "me", registrationId: 1 } as never);
  useE2EEStore.setState(useE2EEStore.getInitialState(), true);
  useMessageStore.getState().invalidateFetchCache();
  useDMStore.getState().invalidateFetchCache();
  useUIStore.setState({ panels: {}, activePanelId: "p" });
  useServerStore.setState({ servers: [{ id: "s", e2ee_enabled: true }] as never, activeServerId: "s", activeServer: null });
});
afterEach(() => vi.useRealTimers());

describe("start-up", () => {
  it("should settle without keys and ask the server for nothing", async () => {
    vi.useFakeTimers();

    await useE2EEStore.getState().initialize("me");
    await vi.advanceTimersByTimeAsync(10_000);

    const state = useE2EEStore.getState();
    expect(state.initStatus).toBe("noKeys");
    expect(canEncrypt(state)).toBe(false);
    expect(state.showRecoveryPrompt).toBe(false);
    expectNoKeyRequests();
  });

  it("should load the keys a device already holds and ask the server for nothing", async () => {
    vi.useFakeTimers();
    vi.mocked(keyStorage.hasLocalKeys).mockResolvedValue(true);

    await useE2EEStore.getState().initialize("me");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(useE2EEStore.getState()).toMatchObject({ initStatus: "ready", localDeviceId: "device-1", showRecoveryPrompt: false });
    expectNoKeyRequests();
  });

  it("should wipe another account's keys and create none in their place", async () => {
    vi.mocked(keyStorage.hasLocalKeys).mockResolvedValue(true);
    vi.mocked(keyStorage.getRegistrationData).mockResolvedValue({ userId: "someone-else", registrationId: 1 } as never);

    await useE2EEStore.getState().initialize("me");

    expect(keyStorage.clearAllE2EEData).toHaveBeenCalledOnce();
    expect(useE2EEStore.getState()).toMatchObject({ initStatus: "noKeys", localDeviceId: null });
    expectNoKeyRequests();
  });

  it("should neither wipe nor publish anything for an account that signed out meanwhile", async () => {
    let answer!: (value: never) => void;
    vi.mocked(keyStorage.hasLocalKeys).mockResolvedValue(true);
    vi.mocked(keyStorage.getRegistrationData).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const starting = useE2EEStore.getState().initialize("first");
    await vi.waitFor(() => expect(keyStorage.getRegistrationData).toHaveBeenCalled());

    await useE2EEStore.getState().reset();
    answer({ userId: "me", registrationId: 1 } as never);
    await starting;

    // The keys belong to the account signing in now.
    expect(keyStorage.clearAllE2EEData).not.toHaveBeenCalled();
    expect(useE2EEStore.getState().initStatus).toBe("uninitialized");
  });
});

describe("key events from the server", () => {
  it.each(["prekey_low", "device_list_update", "device_key_change"])("should answer %s with no request when there are no keys", async (op) => {
    await useE2EEStore.getState().initialize("me");

    await handleSystemEvent({ op, d: {} } as never, {} as never, vi.fn());

    expectNoKeyRequests();
  });

  it("should not top up prekeys nobody can use", async () => {
    useE2EEStore.setState({ initStatus: "ready", localDeviceId: "device-1" });

    await handleSystemEvent({ op: "prekey_low", d: {} } as never, {} as never, vi.fn());

    expect(deviceManager.refreshPreKeys).not.toHaveBeenCalled();
  });
});

describe.each(surfaces)("$name with old encrypted messages", (surface) => {
  it.each(["noKeys", "error"] as const)("should still bring in what was missed (%s)", async (initStatus) => {
    useE2EEStore.setState({ initStatus });
    surface.hold([row("m1"), sealed("m2")]);
    surface.serve([row("m1"), sealed("m2"), row("m3")]);

    await surface.resync();

    expect(surface.held().map((m) => [m.id, m.content])).toEqual([["m1", "text m1"], ["m2", null], ["m3", "text m3"]]);
  });

  it.each(["noKeys", "error"] as const)("should keep text it already holds for the same envelope (%s)", async (initStatus) => {
    useE2EEStore.setState({ initStatus });
    const fileKeys = [{ key: "k" }];
    surface.hold([sealed("m1", { content: "read before", e2ee_file_keys: fileKeys }), sealed("m2", { content: "before the edit" })]);
    surface.serve([sealed("m1"), sealed("m2", { ciphertext: "EDITED" }), row("m3")]);

    await surface.resync();

    expect(surface.held()).toMatchObject([
      { id: "m1", content: "read before", e2ee_file_keys: fileKeys }, { id: "m2", content: null }, { id: "m3" },
    ]);
  });

  it("should check a conversation shown from the device cache once start-up is over", async () => {
    surface.hydrate([row("m1")]);
    surface.serve([row("m1"), row("m2")]);
    useUIStore.setState({
      panels: { p: { id: "p", activeTabId: "t", tabs: [{ id: "t", channelId: "c", type: surface.tab, label: "c",
        serverInfo: { serverId: "s", serverName: "s", serverIconUrl: null } }] } },
    });

    await useE2EEStore.getState().initialize("me");

    await vi.waitFor(() => expect(surface.held().map((m) => m.id)).toEqual(["m1", "m2"]));
  });
});
