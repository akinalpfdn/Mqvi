// A recovery restore replaces every key while the socket keeps delivering. Real Signal, real
// backup crypto and real storage transactions; only the server is faked.
import "fake-indexeddb/auto";
import { x25519 } from "@noble/curves/ed25519.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as deviceManager from "../crypto/deviceManager";
import { decryptDMMessage, encryptDMMessage } from "../crypto/dmEncryption";
import { encodePayload } from "../crypto/e2eePayload";
import { createBackup } from "../crypto/keyBackup";
import { KeysReplacedError } from "../crypto/keyReplacement";
import * as storage from "../crypto/keyStorage";
import * as senderKeys from "../crypto/senderKeyProtocol";
import * as signal from "../crypto/signalProtocol";
import { SignalMessageType, type SessionState } from "../crypto/types";
import { useE2EEStore } from "./e2eeStore";

const api = vi.hoisted(() => ({
  registerDevice: vi.fn(), listMyDevices: vi.fn(), removeDevice: vi.fn(), downloadKeyBackup: vi.fn(),
  uploadKeyBackup: vi.fn(), getPrekeyCount: vi.fn(), uploadPrekeys: vi.fn(), fetchPreKeyBundles: vi.fn(),
}));
vi.mock("../api/e2ee", () => api);

const PASSWORD = "correct horse battery staple";
let backup: Record<string, unknown>;
/** The identity, prekeys and sender key held by the backup. */
let backedUp: Awaited<ReturnType<typeof keys>>;
let peerBundle: Record<string, unknown>;

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

const row = (messageId: string, content = messageId) =>
  ({ messageId, content, channelId: "", dmChannelId: "d", timestamp: 1 });

const keys = async () => ({
  identity: [...((await storage.getIdentityKeyPair())?.privateKey ?? [])],
  preKeys: (await storage.getAllPreKeys()).map(k => [k.id, ...k.privateKey]),
  senderKeys: (await storage.getAllSenderKeys()).map(k => [k.distributionId, k.iteration]),
});

const sessions = async () => (await storage.getAllSessions()).map(s => `${s.userId}:${s.deviceId}`);

const restore = () => useE2EEStore.getState().restoreFromRecovery(PASSWORD);
const send = (device: string) => encryptDMMessage("me", "peer", device, encodePayload("hi"));
const activeDevice = () => useE2EEStore.getState().localDeviceId!;

/** Lets a restore run as far as it can before the held operation is released. */
async function restoreReachedServer() {
  await vi.waitFor(() => expect(api.registerDevice).toHaveBeenCalled(), 5000);
  await new Promise(resolve => setTimeout(resolve, 50));
}

/** A live session with the peer, and a message on it addressed to this device. */
async function incoming(text: string) {
  const privateKey = x25519.utils.randomSecretKey();
  const pair = { privateKey, publicKey: x25519.getPublicKey(privateKey) };
  const chain = crypto.getRandomValues(new Uint8Array(32));
  const session = (userId: string, state: Partial<SessionState>) => storage.saveSession({
    userId, deviceId: "peer-device", createdAt: 0, updatedAt: 0, state: {
      rootKey: new Uint8Array(32), sendingChainKey: null, receivingChainKey: null,
      sendingRatchetKeyPair: pair, receivingRatchetKey: null, skippedMessageKeys: [],
      sendMessageNumber: 0, receiveMessageNumber: 0, previousSendChainLength: 0, ...state,
    },
  });
  await session("fixture", { sendingChainKey: chain });
  await session("peer", { receivingChainKey: chain, receivingRatchetKey: pair.publicKey });
  const wire = await signal.encryptMessage("fixture", "peer-device", encodePayload(text));
  await storage.deleteSession("fixture", "peer-device");
  return JSON.stringify([{ recipient_device_id: activeDevice(), ciphertext: JSON.stringify(wire) }]);
}

/** The peer can only read a first message that carries the prekey handshake, from a known device. */
async function expectFreshSession() {
  const [envelope] = await send(activeDevice());
  expect(envelope).toMatchObject({ message_type: SignalMessageType.PreKey, sender_device_id: activeDevice() });
}

const distribution = (distributionId: string, iteration = 0) => ({
  distributionId, iteration, chainKey: signal.toBase64(new Uint8Array(32).fill(9)),
  publicSigningKey: signal.toBase64(new Uint8Array(32).fill(8)),
});

beforeAll(async () => {
  api.registerDevice.mockResolvedValue({ success: true });
  await storage.clearAllE2EEData();

  await deviceManager.registerNewDevice("peer");
  const request = api.registerDevice.mock.calls[0][0];
  peerBundle = {
    device_id: "peer-device", identity_key: request.identity_key, signing_key: request.signing_key,
    signed_prekey_id: request.signed_prekey_id, signed_prekey: request.signed_prekey,
    signed_prekey_signature: request.signed_prekey_signature, registration_id: request.registration_id,
  };
  await storage.clearAllE2EEData();

  await deviceManager.registerNewDevice("me");
  // A second batch, so the backup holds ids the current device has yet to generate.
  await signal.generateMorePreKeys(101);
  await storage.setMetadata("nextPrekeyId", 201);
  await senderKeys.processDistribution("c", "peer", "peer-device", distribution("backed-up", 5));
  await storage.cacheDecryptedMessages([row("old"), row("both", "from the backup")]);
  backedUp = await keys();
  const { encryptedData, ...rest } = await createBackup(PASSWORD);
  backup = { ...rest, encrypted_data: encryptedData };
});

beforeEach(async () => {
  for (const call of Object.values(api)) call.mockReset().mockResolvedValue({ success: true });
  api.downloadKeyBackup.mockResolvedValue({ success: true, data: backup });
  api.listMyDevices.mockResolvedValue({ success: true, data: [] });
  api.getPrekeyCount.mockResolvedValue({ success: true, data: { count: 100 } });
  api.fetchPreKeyBundles.mockImplementation(async (user: string) =>
    ({ success: true, data: user === "peer" ? [peerBundle] : [] }));
  await storage.clearAllE2EEData();
  const localDeviceId = await deviceManager.registerNewDevice("me");
  await storage.cacheDecryptedMessages([row("local"), row("both", "from this device")]);
  useE2EEStore.setState({ ...useE2EEStore.getInitialState(), initStatus: "ready", localDeviceId });
  api.registerDevice.mockClear();
});

afterEach(() => { vi.restoreAllMocks(); });

const text = async (id: string) => (await storage.getCachedDecryptedMessage(id))?.content;

describe("a recovery restore", () => {
  it("should adopt the backed-up keys under a new device and add the messages this device lacks", async () => {
    const before = activeDevice();
    expect(await restore()).toBe("restored");
    expect(await keys()).toEqual(backedUp);
    expect(activeDevice()).not.toBe(before);
    expect(await storage.getMetadata("deviceId")).toBe(activeDevice());
    expect((await storage.getRegistrationData())?.deviceId).toBe(activeDevice());
    expect(api.registerDevice.mock.calls[0][0].device_id).toBe(activeDevice());
    expect(await storage.getMetadata("nextPrekeyId")).toBe(201);
    expect(await deviceManager.getLegacyDeviceIds()).toHaveLength(1);
    expect([await text("old"), await text("local"), await text("both")]).toEqual(["old", "local", "from this device"]);
    await expectFreshSession();
  });

  it("should keep every message stored at any step of it", async () => {
    const commit = storage.cacheDecryptedMessage;
    const stored: string[] = [];
    const store = () => {
      const id = `during-${stored.length}`;
      stored.push(id);
      return commit(row(id));
    };
    const functions = storage as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of Object.keys(functions)) {
      const original = functions[name];
      if (name === "closeDB") continue;
      vi.spyOn(functions, name).mockImplementation(async (...args) => {
        const early = store();
        const result = await original(...args);
        await Promise.all([early, store()]);
        return result;
      });
    }
    expect(await restore()).toBe("restored");
    vi.restoreAllMocks();
    expect(stored.length).toBeGreaterThan(2);
    const kept = new Set((await storage.getAllCachedMessages()).map(m => m.messageId));
    expect(stored.filter(id => !kept.has(id))).toEqual([]);
  });

  it("should not leave a session from before it when a decrypt finishes late", async () => {
    const ciphertext = await incoming("late");
    const entered = gate(), resume = gate(), save = storage.saveSession;
    vi.spyOn(storage, "saveSession").mockImplementationOnce(async session => {
      entered.release();
      await resume.wait;
      await save(session);
    });
    const received = decryptDMMessage("peer", ciphertext, "peer-device");
    await entered.wait;
    const restored = restore();
    await restoreReachedServer();
    resume.release();
    expect((await received)?.content).toBe("late");
    expect(await restored).toBe("restored");
    expect(await sessions()).toEqual([]);
    await expectFreshSession();
  });

  it("should not let a late sender key save replace the restored one", async () => {
    await senderKeys.processDistribution("c", "peer", "peer-device", distribution("replaced"));
    const entered = gate(), resume = gate(), save = storage.saveSenderKey;
    vi.spyOn(storage, "saveSenderKey").mockImplementationOnce(async key => {
      entered.release();
      await resume.wait;
      await save(key);
    });
    const late = senderKeys.processDistribution("c", "peer", "peer-device", distribution("replaced"));
    await entered.wait;
    const restored = restore();
    await restoreReachedServer();
    resume.release();
    await Promise.all([late, restored]);
    expect((await keys()).senderKeys).toEqual(backedUp.senderKeys);
  });

  it.each(["recipient", "own"])("should refuse a send that read its %s bundles across it", async bundles => {
    const entered = gate(), resume = gate(), old = activeDevice();
    const fetch = api.fetchPreKeyBundles.getMockImplementation()!;
    api.fetchPreKeyBundles.mockImplementation(async (user: string) => {
      if ((user === "me") === (bundles === "own")) {
        entered.release();
        await resume.wait;
      }
      // Another own device, so the self copy has something to encrypt.
      return user === "me" ? { success: true, data: [{ ...peerBundle, device_id: "tablet" }] } : fetch(user);
    });
    const sent = send(old);
    const outcome = expect(sent).rejects.toThrow(KeysReplacedError);
    await entered.wait;
    expect(await restore()).toBe("restored");
    resume.release();
    await outcome;
    expect(await sessions()).toEqual([]);
    api.fetchPreKeyBundles.mockImplementation(fetch);
    await expectFreshSession();
  });

  it("should refuse a message addressed to the device it replaced", async () => {
    const old = activeDevice(), ciphertext = await incoming("too late");
    expect(await restore()).toBe("restored");
    useE2EEStore.setState({ localDeviceId: old });
    await expect(decryptDMMessage("peer", ciphertext, "peer-device")).rejects.toThrow(KeysReplacedError);
    expect(await sessions()).toEqual([]);
  });

  it("should not let a prekey top-up overwrite the restored prekeys", async () => {
    api.getPrekeyCount.mockResolvedValueOnce({ success: true, data: { count: 0 } });
    const entered = gate(), resume = gate(), save = storage.savePreKeys;
    vi.spyOn(storage, "savePreKeys").mockImplementationOnce(async preKeys => {
      entered.release();
      await resume.wait;
      await save(preKeys);
    });
    const topUp = deviceManager.refreshPreKeys(activeDevice()).catch(() => {});
    await entered.wait;
    const restored = restore();
    await restoreReachedServer();
    resume.release();
    await Promise.all([topUp, restored]);
    expect((await keys()).preKeys).toEqual(backedUp.preKeys);
    expect(await storage.getMetadata("nextPrekeyId")).toBe(201);
  });

  it.each(["registration", "storage"])("should leave this device as it was when %s fails", async step => {
    const before = await keys(), device = activeDevice();
    if (step === "registration") api.registerDevice.mockResolvedValue({ success: false, error: "offline" });
    else {
      const put = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args) {
        if (this.name === "senderKeys") throw new DOMException("disk full", "QuotaExceededError");
        return put.apply(this, args);
      });
    }
    expect(await restore()).toBe("failed");
    vi.restoreAllMocks();
    expect(await keys()).toEqual(before);
    expect(await storage.getMetadata("deviceId")).toBe(device);
    expect(activeDevice()).toBe(device);
    expect(await text("local")).toBe("local");
    expect(useE2EEStore.getState().initError).not.toBe("Invalid recovery password");
    // The server must not keep a device nobody holds the keys of.
    const registered = api.registerDevice.mock.calls[0]?.[0].device_id;
    if (step === "storage") expect(api.removeDevice).toHaveBeenCalledWith(registered);
    await expectFreshSession();
  });

  it("should change nothing on a wrong password", async () => {
    const before = await keys();
    expect(await useE2EEStore.getState().restoreFromRecovery("wrong")).toBe("wrongPassword");
    expect(await keys()).toEqual(before);
    expect(api.registerDevice).not.toHaveBeenCalled();
    expect(useE2EEStore.getState()).toMatchObject({ initError: "Invalid recovery password", isGeneratingKeys: false });
  });

  it("should apply one of two overlapping requests and withdraw the other's device", async () => {
    const results = await Promise.all([restore(), restore()]);
    expect(results.sort()).toEqual(["restored", "superseded"]);
    const registered = api.registerDevice.mock.calls.map(([request]) => request.device_id);
    expect(registered).toContain(activeDevice());
    expect(await storage.getMetadata("deviceId")).toBe(activeDevice());
    // The loser may be turned away before it registers; then there is nothing to withdraw.
    expect(api.removeDevice.mock.calls.flat()).toEqual(registered.filter(id => id !== activeDevice()));
  });

  it.each(["signed out", "another account"])("should not be applied once its user is gone (%s)", async next => {
    const paused = gate(), resume = gate();
    api.downloadKeyBackup.mockImplementationOnce(async () => {
      paused.release();
      await resume.wait;
      return { success: true, data: backup };
    });
    const restored = restore();
    await paused.wait;
    await useE2EEStore.getState().reset();
    if (next === "another account") await useE2EEStore.getState().initialize("other");
    const before = await keys(), state = useE2EEStore.getState();
    resume.release();
    expect(await restored).toBe("superseded");
    expect(await keys()).toEqual(before);
    expect(useE2EEStore.getState()).toMatchObject({ initStatus: state.initStatus, localDeviceId: state.localDeviceId });
  });
});

describe("a prekey top-up", () => {
  it.each(["lost response", "second signal"])("should never generate the same ids twice (%s)", async cause => {
    api.getPrekeyCount.mockResolvedValue({ success: true, data: { count: 0 } });
    if (cause === "lost response") api.uploadPrekeys.mockResolvedValueOnce({ success: false, error: "timeout" });
    const first = deviceManager.refreshPreKeys(activeDevice());
    if (cause === "lost response") await first;
    await Promise.all([first, deviceManager.refreshPreKeys(activeDevice())]);
    const ids = api.uploadPrekeys.mock.calls.flatMap(([, request]) =>
      request.one_time_prekeys.map((k: { prekey_id: number }) => k.prekey_id));
    expect(ids).toHaveLength(200);
    expect(new Set(ids).size).toBe(200);
  });
});

describe("signing in as another account", () => {
  it("should not inherit a session the previous account saves late", async () => {
    const ciphertext = await incoming("late");
    const entered = gate(), resume = gate(), save = storage.saveSession;
    vi.spyOn(storage, "saveSession").mockImplementationOnce(async session => {
      entered.release();
      await resume.wait;
      await save(session);
    });
    const received = decryptDMMessage("peer", ciphertext, "peer-device").catch(() => null);
    await entered.wait;
    await useE2EEStore.getState().reset();
    const signedIn = useE2EEStore.getState().initialize("other");
    await new Promise(resolve => setTimeout(resolve, 50));
    resume.release();
    await Promise.all([received, signedIn]);
    expect(await storage.hasLocalKeys()).toBe(false);
    expect(await sessions()).toEqual([]);
  });
});
