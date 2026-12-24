// Use the actual Signal implementation, storage transactions and DM cache. Pause
// after the first receive step or before the cache commit to force the overlap.
import "fake-indexeddb/auto";
import { x25519 } from "@noble/curves/ed25519.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as storage from "../crypto/keyStorage";
import { persistSentPlaintext } from "../crypto/dmEncryption";
import { encodePayload } from "../crypto/e2eePayload";
import * as signal from "../crypto/signalProtocol";
import type { SessionState } from "../crypto/types";
import type { DMChannelWithUser, DMMessage, User, WSMessage } from "../types";
import { useAuthStore } from "./authStore";
import { useE2EEStore } from "./e2eeStore";
import { useDMStore } from "./dmStore";
import { dmSync } from "./dmSync";
import { useUIStore } from "./uiStore";
import { resetDMDeliveryReports } from "./shared/dmDeliveryReports";
import { conversationsInterrupted, readOpenConversations } from "./shared/openConversations";
import { resetUserState } from "./shared/resetUserState";
import { dispatchInConversationOrder } from "../hooks/ws/conversationOrder";
import { handleDMEvent } from "../hooks/ws/dmEventHandlers";
import { resyncOpenTabs } from "../hooks/ws/systemEventHandlers";

const api = vi.hoisted(() => ({ getDMMessages: vi.fn(), listDMChannels: vi.fn(),
  markDMDelivered: vi.fn(async () => ({ success: true })) }));
vi.mock("../api/dm", () => api);
vi.mock("../utils/sounds", () => ({ playNotificationSound: vi.fn() }));

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

const attachment = { key: "test", iv: "iv", filename: "a.png", mimeType: "image/png", originalSize: 3, digest: "d" };
let messages: DMMessage[];
const texts = ["one", "two", "three", "four", "five"];
const visible = () => useDMStore.getState().messagesByChannel.d?.map(m => m.content);
const cached = () => Promise.all(texts.map(async text => (await storage.getCachedDecryptedMessage(text))?.content));

/** What a return to the app does, without the batching around it. */
function resumeApp() {
  conversationsInterrupted();
  void readOpenConversations();
  return useDMStore.getState().fetchChannels();
}

beforeEach(async () => {
  await storage.clearAllE2EEData();
  useDMStore.setState(useDMStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  useAuthStore.setState({ user: { id: "me" } as User });
  await storage.setMetadata("deviceId", "phone");
  useE2EEStore.setState({ initStatus: "ready", localDeviceId: "phone" });
  useUIStore.getState().openTab("d", "dm", "Peer");
  const channel = { id: "d", last_message: { id: "five", edited_at: null } } as DMChannelWithUser;
  useDMStore.setState({ channels: [channel] });
  api.listDMChannels.mockResolvedValue({ success: true, data: [channel] });

  // Matched sessions on one chain, as in ratchetConcurrency.test.ts.
  const privateKey = x25519.utils.randomSecretKey();
  const pair = { privateKey, publicKey: x25519.getPublicKey(privateKey) };
  const chain = crypto.getRandomValues(new Uint8Array(32));
  const session = (userId: string, state: Partial<SessionState>) => storage.saveSession({
    userId, deviceId: "dev", createdAt: 0, updatedAt: 0, state: {
      rootKey: new Uint8Array(32), sendingChainKey: null, receivingChainKey: null,
      sendingRatchetKeyPair: pair, receivingRatchetKey: null, skippedMessageKeys: [],
      sendMessageNumber: 0, receiveMessageNumber: 0, previousSendChainLength: 0, ...state,
    },
  });
  await session("me", { sendingChainKey: chain });
  await session("peer", { receivingChainKey: chain, receivingRatchetKey: pair.publicKey });
  messages = [];
  for (const text of texts) {
    const wire = await signal.encryptMessage("me", "dev", encodePayload(text, text === "one" ? [attachment] : undefined));
    messages.push({ id: text, user_id: "peer", dm_channel_id: "d", sender_device_id: "dev",
      encryption_version: 1, created_at: new Date(messages.length * 1000).toISOString(),
      ciphertext: JSON.stringify([{ recipient_device_id: "phone", ciphertext: JSON.stringify(wire) }]),
    } as DMMessage);
  }
  api.getDMMessages.mockReset().mockResolvedValue({ success: true, data: { messages, has_more: false } });
});

afterEach(() => {
  useDMStore.getState().invalidateFetchCache();
  resetDMDeliveryReports();
  api.markDMDelivered.mockClear();
  vi.restoreAllMocks();
});

it.each(["initial", "resume", "cache commit"])("preserves every received message across ready during %s", async phase => {
  const dm = useDMStore.getState();
  const paused = gate(), resume = gate();
  const decrypt = vi.spyOn(signal, "decryptMessage");
  const save = storage.saveSession, commit = storage.cacheDecryptedMessages;
  if (phase === "cache commit") {
    vi.spyOn(storage, "cacheDecryptedMessages").mockImplementationOnce(async rows => {
      paused.release();
      await resume.wait;
      await commit(rows);
    });
  } else {
    vi.spyOn(storage, "saveSession").mockImplementationOnce(async s => {
      await save(s);
      paused.release();
      await resume.wait;
    });
  }
  const first = phase === "resume" ? resumeApp() : dm.fetchMessages("d");
  await paused.wait;
  await dm.fetchChannels("ready");
  const next = resyncOpenTabs();
  resume.release();
  await Promise.all([first, next]);
  expect(visible()).toEqual(texts);
  expect(await cached()).toEqual(texts);
  dmSync.forget("d");
  await dm.fetchMessages("d");
  expect(visible()).toEqual(texts);
  expect(useDMStore.getState().messagesByChannel.d[0].e2ee_file_keys).toEqual([attachment]);
  expect(decrypt).toHaveBeenCalledTimes(texts.length);
});

it("shares the socket read with an inbox retry, a mount and the gallery", async () => {
  const dm = useDMStore.getState();
  useDMStore.setState({ messagesByChannel: { d: [] } });
  const pause = gate(), read = api.getDMMessages.getMockImplementation()!;
  api.getDMMessages.mockImplementationOnce(async () => { await pause.wait; return read(); });
  const list = dm.fetchChannels("ready");
  const socket = resyncOpenTabs();
  await list;
  await dm.fetchChannels();
  const mount = dm.fetchMessages("d"), gallery = dm.resyncChannel("d");
  pause.release();
  await Promise.all([socket, mount, gallery]);
  expect(api.getDMMessages).toHaveBeenCalledTimes(1);
  expect(await gallery).toEqual(texts);
  expect(visible()).toEqual(texts);
});

it("keeps the loading indicator until the replacement page settles", async () => {
  const dm = useDMStore.getState();
  const pause = gate(), read = api.getDMMessages.getMockImplementation()!;
  api.getDMMessages.mockImplementationOnce(read).mockImplementationOnce(async () => { await pause.wait; return read(); });
  const first = dm.fetchMessages("d");
  const list = dm.fetchChannels("ready");
  const next = resyncOpenTabs();
  await first;
  const loading = useDMStore.getState().loadingByChannel.d;
  pause.release();
  await Promise.all([list, next]);
  expect(loading).toBe(true);
  expect(visible()).toEqual(texts);
  expect(useDMStore.getState().loadingByChannel.d).toBeUndefined();
});

it.each(["older", "socket"])("does not decrypt a message twice when history overlaps another read (%s)", async source => {
  const dm = useDMStore.getState();
  const last = messages[messages.length - 1];
  useDMStore.setState({ messagesByChannel: { d: [{ ...last, content: "five" }] }, hasMoreByChannel: { d: true } });
  const entered = gate(), resume = gate();
  const save = storage.saveSession;
  vi.spyOn(storage, "saveSession").mockImplementationOnce(async s => {
    await save(s);
    entered.release();
    await resume.wait;
  });
  const decrypt = vi.spyOn(signal, "decryptMessage");
  const latest = dm.resyncChannel("d");
  await entered.wait;
  api.getDMMessages.mockResolvedValueOnce({ success: true, data: { messages: messages.slice(0, -1), has_more: false } });
  const other = source === "older" ? dm.fetchOlderMessages("d") :
    handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
  resume.release();
  await Promise.all([latest, other]);
  expect(decrypt).toHaveBeenCalledTimes(texts.length);
  expect(visible()).toEqual(texts);
  expect(await cached()).toEqual(texts);
});

it("reuses a live receive when history arrives second and keeps attachment keys through a live edit", async () => {
  const dm = useDMStore.getState();
  const decrypt = vi.spyOn(signal, "decryptMessage");
  const live = handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
  await Promise.all([live, dm.fetchMessages("d")]);
  expect(visible()).toEqual(texts);
  expect(decrypt).toHaveBeenCalledTimes(5);
  const wire = await signal.encryptMessage("me", "dev", encodePayload("updated"));
  const edit = { ...messages[0], edited_at: new Date(9000).toISOString(),
    ciphertext: JSON.stringify([{ recipient_device_id: "phone", ciphertext: JSON.stringify(wire) }]) };
  await handleDMEvent({ op: "dm_message_update", d: edit } as WSMessage);
  expect(visible()?.[0]).toBe("updated");
  expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "updated", fileKeys: [attachment] });
});

it.each(["logout", "delete"])("respects %s while receiving and while waiting for the conversation lock", async change => {
  const dm = useDMStore.getState();
  const entered = gate(), resume = gate();
  const save = storage.saveSession;
  vi.spyOn(storage, "saveSession").mockImplementationOnce(async s => {
    await save(s);
    entered.release();
    await resume.wait;
  });
  const first = dm.fetchMessages("d");
  await entered.wait;
  const event = handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
  if (change === "logout") {
    dm.invalidateFetchCache();
    useAuthStore.setState({ user: { id: "other" } as User });
  } else {
    dm.handleDMMessageDelete({ dm_channel_id: "d", id: "one" });
  }
  resume.release();
  await Promise.all([first, event]);
  expect(visible()).toEqual(change === "logout" ? undefined : texts.slice(1));
  expect(await storage.getCachedDecryptedMessage("one")).toBeNull();
});

async function caption(text: string, files?: typeof attachment[]) {
  const wire = await signal.encryptMessage("me", "dev", encodePayload(text, files));
  return { ...messages[0], edited_at: new Date(9000).toISOString(),
    ciphertext: JSON.stringify([{ recipient_device_id: "phone", ciphertext: JSON.stringify(wire) }]) };
}

it.each(["socket", "history"])("keeps disk-only attachment keys after a caption-only %s edit", async source => {
  const dm = useDMStore.getState();
  await dm.fetchMessages("d");
  dmSync.forget("d");
  const edit = await caption("edited");
  if (source === "socket") await handleDMEvent({ op: "dm_message_update", d: edit } as WSMessage);
  messages[0] = edit;
  await dm.fetchMessages("d");
  expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "edited", fileKeys: [attachment] });
  expect(useDMStore.getState().messagesByChannel.d[0].e2ee_file_keys).toEqual([attachment]);
});

it("keeps consecutive edits in order even after the socket ordering timeout", async () => {
  await useDMStore.getState().fetchMessages("d");
  const first = await caption("first"), second = await caption("second");
  const entered = gate(), resume = gate();
  const save = storage.saveSession;
  vi.spyOn(storage, "saveSession").mockImplementationOnce(async s => {
    await save(s);
    entered.release();
    await resume.wait;
  });
  const jobs: Promise<boolean>[] = [];
  const edit = (d: DMMessage) => dispatchInConversationOrder({ op: "dm_message_update", d } as WSMessage, async event => {
    const job = handleDMEvent(event);
    jobs.push(job);
    await job;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const a = edit(first);
    await entered.wait;
    const b = edit(second);
    await vi.advanceTimersByTimeAsync(10001);
    expect(jobs).toHaveLength(2);
    resume.release();
    await Promise.all([a, b, ...jobs]);
    expect(visible()?.[0]).toBe("second");
    expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "second", fileKeys: [attachment] });
  } finally {
    resume.release();
    vi.useRealTimers();
  }
});

it.each(["page", "socket"])("persists a %s receive even if its first cache transaction aborts", async source => {
  const dm = useDMStore.getState();
  const entered = gate(), resume = gate();
  vi.spyOn(storage, "cacheDecryptedMessages").mockImplementationOnce(async () => {
    entered.release();
    await resume.wait;
    throw new Error("aborted");
  });
  const first = source === "page" ? dm.fetchMessages("d") :
    handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
  await entered.wait;
  await dm.fetchChannels("ready");
  const next = resyncOpenTabs();
  resume.release();
  await Promise.all([first, next]);
  expect(visible()).toEqual(texts);
  expect(await cached()).toEqual(texts);
});

it.each(["create", "older page", "prior edit"])("does not replace a cached edit with a late %s", async source => {
  const dm = useDMStore.getState();
  const original = source === "prior edit" ? { ...await caption("old"), edited_at: new Date(8000).toISOString() } : messages[0];
  const edited = await caption("latest", [attachment]);
  messages[0] = edited;
  const gateOlder = gate();
  let older;
  if (source === "older page") {
    useDMStore.setState({ messagesByChannel: { d: [messages[4]] }, hasMoreByChannel: { d: true } });
    api.getDMMessages.mockImplementationOnce(async () => {
      await gateOlder.wait;
      return { success: true, data: { messages: [original], has_more: false } };
    });
    older = dm.fetchOlderMessages("d");
  }
  await dm.resyncChannel("d");
  expect(visible()?.[0]).toBe("latest");
  if (older) {
    gateOlder.release();
    await older;
  } else {
    await handleDMEvent({ op: source === "create" ? "dm_message_create" : "dm_message_update", d: original } as WSMessage);
    await handleDMEvent({ op: "dm_message_update", d: edited } as WSMessage);
  }
  dmSync.forget("d");
  await dm.fetchMessages("d");
  expect(visible()?.[0]).toBe("latest");
  expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "latest", fileKeys: [attachment] });
});

it.each(["socket", "history"])("preserves a sender's legacy disk-only keys after a caption edit via %s", async source => {
  // This account sent the original on this device, then edited on another.
  useAuthStore.setState({ user: { id: "peer" } as User });
  await persistSentPlaintext("one", "d", "original", [attachment], messages[0].ciphertext!);
  const edit = await caption("edited");
  messages[0] = edit;
  if (source === "socket") await handleDMEvent({ op: "dm_message_update", d: edit } as WSMessage);
  await useDMStore.getState().fetchMessages("d");
  expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "edited", fileKeys: [attachment] });
});

/** Holds the first receive after its ratchet step is spent, before its plaintext is stored. */
function pauseAfterRatchet() {
  const entered = gate(), resume = gate();
  const save = storage.saveSession;
  vi.spyOn(storage, "saveSession").mockImplementationOnce(async s => {
    await save(s);
    entered.release();
    await resume.wait;
  });
  return { entered, resume };
}

const unread = () => useDMStore.getState().dmUnreadCounts.d ?? 0;

// Recovery and device setup refresh the keys of the account that stays signed in.
describe("a key refresh for the same account", () => {
  it("still stores and announces a live message that was being decrypted", async () => {
    const dm = useDMStore.getState();
    const { entered, resume } = pauseAfterRatchet();
    const live = handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
    await entered.wait;
    dm.invalidateFetchCache();
    resume.release();
    await live;
    expect(await storage.getCachedDecryptedMessage("one")).toMatchObject({ content: "one", fileKeys: [attachment] });
    expect(unread()).toBe(1);
    expect(useDMStore.getState().channels[0].last_message?.id).toBe("one");
  });

  it.each(["latest", "older"])("keeps every message of the %s page and one queued behind it, decrypting each once", async page => {
    const dm = useDMStore.getState();
    const decrypt = vi.spyOn(signal, "decryptMessage");
    const wire = await signal.encryptMessage("me", "dev", encodePayload("six"));
    const six = { ...messages[4], id: "six", created_at: new Date(9000).toISOString(),
      ciphertext: JSON.stringify([{ recipient_device_id: "phone", ciphertext: JSON.stringify(wire) }]) };
    if (page === "older") {
      useDMStore.setState({ messagesByChannel: { d: [{ ...six, id: "held", encryption_version: 0, content: "held" }] },
        hasMoreByChannel: { d: true } });
    }
    const { entered, resume } = pauseAfterRatchet();
    const read = page === "older" ? dm.fetchOlderMessages("d") : dm.fetchMessages("d");
    await entered.wait;
    const live = handleDMEvent({ op: "dm_message_create", d: six } as WSMessage);
    dm.invalidateFetchCache();
    messages.push(six);
    const refill = dm.fetchMessages("d");
    resume.release();
    await Promise.all([read, live, refill]);
    expect(await cached()).toEqual(texts);
    expect(visible()).toEqual([...texts, "six"]);
    expect(unread()).toBe(1);
    expect(decrypt).toHaveBeenCalledTimes(6);
  });

  it("drops a receive that outlives a sign-out, even if the same account returns", async () => {
    const { entered, resume } = pauseAfterRatchet();
    const live = handleDMEvent({ op: "dm_message_create", d: messages[0] } as WSMessage);
    await entered.wait;
    useAuthStore.setState({ user: null });
    resetUserState();
    useAuthStore.setState({ user: { id: "me" } as User });
    resume.release();
    await live;
    expect(unread()).toBe(0);
    expect(api.markDMDelivered).not.toHaveBeenCalled();
  });
});

it.each(["ready", "key refresh"])("cancels the reads replaced by a %s without treating them as failures", async cause => {
  const dm = useDMStore.getState();
  const pause = gate();
  const stalled = async () => { await pause.wait; return { success: false, httpStatus: 0 }; };
  api.listDMChannels.mockImplementationOnce(stalled);
  api.getDMMessages.mockImplementationOnce(stalled);
  const first = resumeApp();
  await vi.waitFor(() => expect(api.getDMMessages).toHaveBeenCalledOnce());
  const page: AbortSignal = api.getDMMessages.mock.calls[0][3];
  const list: AbortSignal = api.listDMChannels.mock.calls.at(-1)![0];
  if (cause === "ready") await Promise.all([dm.fetchChannels("ready"), resyncOpenTabs()]);
  else {
    dm.invalidateFetchCache();
    await dm.fetchMessages("d");
  }
  expect(page.aborted).toBe(true);
  // Only a newer list replaces a list. A key refresh does not change who may see what.
  expect(list.aborted).toBe(cause === "ready");
  pause.release();
  await first;
  expect(visible()).toEqual(texts);
  expect(api.getDMMessages).toHaveBeenCalledTimes(2);
  expect(api.getDMMessages.mock.calls[1][3].aborted).toBe(false);
  if (cause === "ready") expect(useDMStore.getState().listFailed).toBe(false);
});
