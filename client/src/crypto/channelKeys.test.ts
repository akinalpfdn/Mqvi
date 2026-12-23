/**
 * Which sender key opens a channel message. A sender re-keys at its own pace, so a member meets
 * messages from the key it holds, from a newer one and, scrolling back, from older ones.
 *
 * Real protocol and channel code; storage is per device in memory, and the server keeps every
 * published key, newest first, as sqlite_group_session.go does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../types";
import type { SenderKeyMessage, StoredSenderKey } from "./types";

type Device = { userId: string; id: string; senderKeys: Map<string, StoredSenderKey>; metadata: Map<string, unknown> };
let current: Device;

vi.mock("./keyStorage", () => ({
  getSenderKey: vi.fn(async (c: string, u: string, d: string) => {
    const device = current;
    await Promise.resolve();
    return structuredClone(device.senderKeys.get(`${c}:${u}:${d}`)) ?? null;
  }),
  saveSenderKey: vi.fn(async (k: StoredSenderKey) => {
    const device = current;
    await Promise.resolve();
    device.senderKeys.set(`${k.channelId}:${k.senderUserId}:${k.senderDeviceId}`, structuredClone(k));
  }),
  getMetadata: vi.fn(async (k: string) => current.metadata.get(k) ?? null),
  setMetadata: vi.fn(async (k: string, v: unknown) => { current.metadata.set(k, v); }),
  cacheDecryptedMessages: vi.fn(async () => {}),
}));

const api = vi.hoisted(() => ({ fetchGroupSessions: vi.fn(), uploadGroupSession: vi.fn() }));
vi.mock("../api/e2ee", () => api);

const { decryptChannelMessage, decryptChannelMessages, encryptChannelMessage } = await import("./channelEncryption");
const { createDistribution } = await import("./senderKeyProtocol");
const { encodePayload } = await import("./e2eePayload");
const { useE2EEStore } = await import("../stores/e2eeStore");
const { useServerStore } = await import("../stores/serverStore");

const C = "channel";
let published: { sender_user_id: string; sender_device_id: string; session_data: string }[];
let sender: Device, member: Device;
let sent = 0;

const device = (userId: string): Device => ({ userId, id: `${userId}-1`, senderKeys: new Map(), metadata: new Map() });

function as<T>(d: Device, run: () => Promise<T>): Promise<T> {
  current = d;
  return run();
}

const send = (text: string): Promise<Message> => as(sender, async () => {
  const wire = await encryptChannelMessage(C, sender.userId, sender.id, encodePayload(text));
  return { id: `m${sent++}`, channel_id: C, user_id: sender.userId, sender_device_id: sender.id, encryption_version: 1,
    ciphertext: JSON.stringify(wire), created_at: "2026-12-23T00:00:00Z" } as Message;
});

/** What the sender does when its key is used up: a new one, published before it is used. */
const rekey = () => as(sender, async () => {
  const distribution = await createDistribution(C, sender.userId, sender.id);
  await api.uploadGroupSession("s", C, sender.id, { session_data: JSON.stringify(distribution) });
});

const live = async (message: Message) =>
  (await decryptChannelMessage(message.user_id, C, message.ciphertext!, message.sender_device_id!))?.content;
const page = async (messages: Message[]) => (await decryptChannelMessages(messages)).map(m => m.content);
const held = (d: Device) => d.senderKeys.get(`${C}:${sender.userId}:${sender.id}`)!;
const keyOf = (message: Message) => (JSON.parse(message.ciphertext!) as SenderKeyMessage).distributionId;

beforeEach(() => {
  published = [];
  api.uploadGroupSession.mockReset().mockImplementation(async (_s, _c, id: string, req: { session_data: string }) => {
    published.unshift({ sender_user_id: sender.userId, sender_device_id: id, session_data: req.session_data });
    return { success: true };
  });
  api.fetchGroupSessions.mockReset().mockImplementation(async () => ({ success: true, data: published }));
  useServerStore.setState({ activeServerId: "s" });
  useE2EEStore.setState({ initStatus: "ready", decryptionErrors: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  sender = device("sender");
  member = device("member");
});

describe("a member reading a channel", () => {
  it("should open a message sent with a newer key while the held one still looks usable", async () => {
    const first = await send("first");
    expect(await as(member, () => live(first))).toBe("first");
    await rekey();
    const second = await send("second");
    expect(await as(member, () => live(second))).toBe("second");
    // The new key is kept: the next message costs no request.
    const third = await send("third");
    expect(await as(member, () => live(third))).toBe("third");
    expect(api.fetchGroupSessions).toHaveBeenCalledTimes(2);
  });

  it("should open a page that spans several keys with one request, and keep the newest", async () => {
    const messages = [await send("a1"), await send("a2")];
    await rekey();
    messages.push(await send("b1"));
    await rekey();
    messages.push(await send("c1"));
    expect(await as(member, () => page(messages))).toEqual(["a1", "a2", "b1", "c1"]);
    expect(api.fetchGroupSessions).toHaveBeenCalledTimes(1);
    expect(held(member).distributionId).toBe(keyOf(messages[3]));
  });

  it("should not trade the current key for an older one when scrolling back", async () => {
    const old = [await send("a1"), await send("a2"), await send("a3")];
    await rekey();
    const now = await send("b1"), next = await send("b2");
    expect(await as(member, () => live(now))).toBe("b1");
    api.fetchGroupSessions.mockClear();
    expect(await as(member, () => page(old))).toEqual(["a1", "a2", "a3"]);
    expect(await as(member, () => live(next))).toBe("b2");
    expect(api.fetchGroupSessions).toHaveBeenCalledTimes(1);
  });

  it("should open an older page and live messages that arrive while it loads", async () => {
    const old = [await send("a1"), await send("a2"), await send("a3")];
    await rekey();
    const now = [await send("b1"), await send("b2"), await send("b3")];
    const [history, ...arrived] = await as(member, () => Promise.all([page(old), ...now.map(live)]));
    expect(history).toEqual(["a1", "a2", "a3"]);
    expect(arrived).toEqual(["b1", "b2", "b3"]);
  });

  it.each(["unpublished", "damaged", "forged"])("should keep the key it holds when the other one is %s", async state => {
    const first = await send("held");
    expect(await as(member, () => live(first))).toBe("held");
    const before = structuredClone(held(member));
    await rekey();
    const second = await send("second");
    if (state === "unpublished") published.shift();
    if (state === "damaged") published[0].session_data = JSON.stringify({ distributionId: keyOf(second) });
    if (state === "forged") {
      const other = JSON.parse(published[1].session_data);
      published[0].session_data = JSON.stringify({ ...other, distributionId: keyOf(second) });
    }
    expect(await as(member, () => page([second]))).toEqual([null]);
    expect(held(member)).toEqual(before);
  });

  it("should keep opening messages with an expired key when the server cannot be asked", async () => {
    const first = await send("first"), second = await send("second");
    await as(member, () => live(first));
    held(member).createdAt = 0;
    api.fetchGroupSessions.mockResolvedValue({ success: false, httpStatus: 0 });
    expect(await as(member, () => live(second))).toBe("second");
  });

  it("should complete a key stored without its start, without losing its place", async () => {
    const messages = [await send("one"), await send("two"), await send("three")];
    await as(member, () => live(messages[1]));
    delete held(member).initialChainKey;
    expect(await as(member, () => live(messages[0]))).toBe("one");
    expect(held(member)).toMatchObject({ iteration: 2, initialChainKey: expect.anything() });
    expect(await as(member, () => live(messages[2]))).toBe("three");
  });
});

describe("a sender reading its own channel history", () => {
  it("should open what it sent with earlier keys and go on sending with the current one", async () => {
    const old = [await send("a1"), await send("a2")];
    await rekey();
    const now = await send("b1");
    expect(await as(sender, () => page([...old, now]))).toEqual(["a1", "a2", "b1"]);
    const next = await send("b2");
    expect(keyOf(next)).toBe(keyOf(now));
    expect(await as(member, () => live(next))).toBe("b2");
  });

  it.each(["same", "earlier"])("should not revive a used-up key by opening a message from the %s one", async source => {
    const earlier = await send("earlier");
    if (source === "earlier") await rekey();
    const last = await send("last");
    held(sender).iteration = 100;
    expect(await as(sender, () => page([source === "earlier" ? earlier : last]))).toEqual([source === "earlier" ? "earlier" : "last"]);
    expect(held(sender)).toMatchObject({ distributionId: keyOf(last), iteration: 100 });
    const next = await send("next");
    expect(keyOf(next)).not.toBe(keyOf(last));
    expect(await as(member, () => live(next))).toBe("next");
  });

  it("should keep a new sending key when an old message is opened before it is published", async () => {
    const old = await send("old");
    held(sender).iteration = 100;
    const publish = api.uploadGroupSession.getMockImplementation()!;
    api.uploadGroupSession.mockImplementationOnce(async (...args) => {
      expect(await live(old)).toBe("old");
      return publish(...args);
    });
    const next = await send("next");
    expect(keyOf(next)).not.toBe(keyOf(old));
    expect(await as(member, () => live(next))).toBe("next");
  });

  // Earlier versions let a received copy of an old key take the place of the current one.
  it("should replace a sending key that was overwritten by an earlier one", async () => {
    await send("a1");
    const earlier = structuredClone(held(sender));
    await rekey();
    sender.senderKeys.set(`${C}:${sender.userId}:${sender.id}`, earlier);
    const next = await send("next");
    expect(await as(member, () => live(next))).toBe("next");
  });
});
