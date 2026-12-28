/**
 * Optimistic send: a message shows at once, is confirmed by whichever of the send response and the
 * echo arrives first, and on a lost answer is retried under the nonce it already had — so the
 * server, which dedupes on that nonce, stores it once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DMChannelWithUser, DMMessage, Message, User } from "../types";

const messageApi = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  sendEncryptedMessage: vi.fn(),
  getMessages: vi.fn(),
}));
vi.mock("../api/messages", () => messageApi);

const dmApi = vi.hoisted(() => ({
  sendDMMessage: vi.fn(),
  sendEncryptedDMMessage: vi.fn(),
  getDMMessages: vi.fn(),
  listDMChannels: vi.fn(async () => ({ success: false })),
}));
vi.mock("../api/dm", () => dmApi);

const dmCrypto = vi.hoisted(() => ({
  encryptDMMessage: vi.fn(),
  decryptDMMessages: vi.fn(async (m: unknown[]) => m),
  decryptDMMessage: vi.fn(),
  persistSentPlaintext: vi.fn(async () => {}),
  cacheEditPlaintext: vi.fn(),
  popEditPlaintext: vi.fn(),
}));
vi.mock("../crypto/dmEncryption", async load => ({
  ...await load<typeof import("../crypto/dmEncryption")>(), ...dmCrypto,
}));
vi.mock("../crypto/channelEncryption", () => ({
  encryptChannelMessage: vi.fn(),
  decryptChannelMessages: vi.fn(async (m: unknown[]) => m),
  decryptChannelMessage: vi.fn(),
}));
vi.mock("../crypto/keyStorage", () => ({
  cacheDecryptedMessage: vi.fn(async () => {}),
  cacheDecryptedMessages: vi.fn(async () => {}),
  getCachedDecryptedMessage: vi.fn(async () => null),
}));

const toast = vi.hoisted(() => vi.fn());
vi.mock("./toastStore", () => ({ useToastStore: { getState: () => ({ addToast: toast }) } }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../utils/sounds", () => ({ playNotificationSound: vi.fn() }));

const { useMessageStore } = await import("./messageStore");
const { useDMStore } = await import("./dmStore");
const { useOutboxStore, resetOutbox, SEND_TIMEOUT_MS, classifyFailure } = await import("./outboxStore");
const { useServerStore } = await import("./serverStore");
const { useAuthStore } = await import("./authStore");
const { useE2EEStore } = await import("./e2eeStore");
const { useConfirmStore } = await import("./confirmStore");
const { handleDMEvent } = await import("../hooks/ws/dmEventHandlers");

const me = { id: "me", username: "me" } as User;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const stored = (id: string, nonce: string, extra: Partial<Message> = {}): Message =>
  ({ id, channel_id: "c1", user_id: "me", content: "hi", client_nonce: nonce, author: me, ...extra }) as Message;

const pendingIn = (conversationId: string) => useOutboxStore.getState().pendingByConversation[conversationId] ?? [];
const channelIds = () => (useMessageStore.getState().messagesByChannel["c1"] ?? []).map((m) => m.id);
/** The nonce the store handed the API: the 8th argument of sendMessage. */
const sentNonce = (call: number) => messageApi.sendMessage.mock.calls[call][7] as string;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetOutbox();
  vi.clearAllMocks();
  useAuthStore.setState({ user: me });
  useConfirmStore.setState({ options: null, resolver: null });
  useServerStore.setState({ servers: [{ id: "s1", e2ee_enabled: false }] as never, activeServerId: "s1", activeServer: null });
  useMessageStore.setState({ messagesByChannel: { c1: [] } });
  useDMStore.setState({
    channels: [{ id: "d1", e2ee_enabled: false, other_user: { id: "bob" } } as DMChannelWithUser],
    messagesByChannel: { d1: [] }, policyPending: false, listFailed: false,
  });
  useE2EEStore.setState({ initStatus: "ready", localDeviceId: "dev1" });
  URL.createObjectURL = vi.fn(() => "blob:local");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pending delivery ownership", () => {
  it("never retries a prepared plaintext DM when another device enabled encryption", async () => {
    dmApi.sendDMMessage.mockResolvedValue({ success: false, httpStatus: 0 });
    const dm = useDMStore.getState();
    await dm.sendMessage("d1", "private");
    await flush();
    dm.handleDMChannelUpdate({ ...dm.channels[0], e2ee_enabled: true });
    dm.retryFailedSends();
    await flush();
    expect(dmApi.sendDMMessage).toHaveBeenCalledTimes(1);
    expect(pendingIn("d1")[0].status).toBe("failed");
  });

  it("blocks manual plaintext replay when the reconnect list failed", async () => {
    dmApi.sendDMMessage.mockResolvedValue({ success: false, httpStatus: 0 });
    const dm = useDMStore.getState();
    await dm.sendMessage("d1", "private");
    await flush();
    await dm.fetchChannels("ready");
    dm.retryPending(pendingIn("d1")[0].nonce);
    await flush();
    expect(dmApi.sendDMMessage).toHaveBeenCalledTimes(1);
    expect(pendingIn("d1")[0]).toMatchObject({ status: "failed", failure: "transient" });
  });

  it("honors the ready policy even with an active server detail from before disconnect", async () => {
    messageApi.sendMessage.mockResolvedValue({ success: false, httpStatus: 0 });
    await useMessageStore.getState().sendMessage("c1", "private");
    await flush();
    useServerStore.setState({ activeServer: { id: "s1", e2ee_enabled: false } as never });
    const servers = await import("../api/servers");
    const detail = deferred<Awaited<ReturnType<typeof servers.getServer>>>();
    const fetch = vi.spyOn(servers, "getServer").mockReturnValueOnce(detail.promise);
    const loading = useServerStore.getState().fetchActiveServer();
    useServerStore.getState().setServersFromReady([{ id: "s1", e2ee_enabled: true } as never]);
    detail.resolve({ success: true, data: { id: "s1", e2ee_enabled: false } as never });
    await loading;
    fetch.mockRestore();
    useMessageStore.getState().retryFailedSends();
    await flush();
    expect(messageApi.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("checks policy after asynchronous preparation, even on the first send", async () => {
    const { encryptChannelMessage } = await import("../crypto/channelEncryption");
    const wait = deferred<Awaited<ReturnType<typeof encryptChannelMessage>>>();
    vi.mocked(encryptChannelMessage).mockReturnValueOnce(wait.promise);
    useServerStore.setState({ servers: [{ id: "s1", e2ee_enabled: true }] as never });
    await useMessageStore.getState().sendMessage("c1", "secret");
    await flush();
    useServerStore.setState({ servers: [{ id: "s1", e2ee_enabled: false }] as never });
    wait.resolve({ distributionId: "dist" } as never);
    await flush();
    expect(messageApi.sendEncryptedMessage).not.toHaveBeenCalled();
    useMessageStore.getState().retryPending(pendingIn("c1")[0].nonce);
    await flush();
    expect(messageApi.sendMessage).not.toHaveBeenCalled();
  });

  describe("a message queued encrypted before encryption was switched off", () => {
    const leftover = (kind: "dm" | "channel") => useOutboxStore.getState().add({
      nonce: "old", kind, ownerId: "me", sendMode: "e2ee", conversationId: kind === "dm" ? "d1" : "c1",
      serverId: kind === "dm" ? undefined : "s1", content: "secret", files: [], attachments: [], replyToId: null,
      referencedMessage: null, createdAt: "2026-12-01T10:00:00Z", status: "failed", failure: "transient",
    });
    const surfaces = [
      { kind: "dm", id: "d1", store: () => useDMStore.getState(), send: dmApi.sendDMMessage, sealed: dmApi.sendEncryptedDMMessage },
      { kind: "channel", id: "c1", store: () => useMessageStore.getState(), send: messageApi.sendMessage, sealed: messageApi.sendEncryptedMessage },
    ] as const;

    it.each(surfaces)("should never go out by itself ($kind)", async ({ kind, id, store, send, sealed }) => {
      leftover(kind);
      store().retryFailedSends();
      await flush();
      store().retryFailedSends();
      await flush();
      expect(send).not.toHaveBeenCalled();
      expect(sealed).not.toHaveBeenCalled();
      expect(useConfirmStore.getState().options).toBeNull();
      expect(pendingIn(id)[0]).toMatchObject({ content: "secret", status: "failed", failure: "rejected" });
    });

    it.each(surfaces)("should stay when the user does not agree to plaintext ($kind)", async ({ kind, id, store, send }) => {
      leftover(kind);
      store().retryPending("old");
      await flush();
      expect(useConfirmStore.getState().options).toMatchObject({ message: "chat:sendUnencryptedConfirm" });
      useConfirmStore.getState().cancel();
      await flush();
      expect(send).not.toHaveBeenCalled();
      expect(pendingIn(id)[0]).toMatchObject({ sendMode: "e2ee", status: "failed" });
    });

    it.each(surfaces)("should go out as plaintext under the same nonce once the user agrees ($kind)", async ({ kind, id, store, send, sealed }) => {
      send.mockResolvedValue({ success: false, httpStatus: 0 });
      leftover(kind);
      store().retryPending("old");
      await flush();
      useConfirmStore.getState().confirm();
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]).toContain("old");
      expect(send.mock.calls[0]).toContain("secret");
      expect(sealed).not.toHaveBeenCalled();
      expect(pendingIn(id)[0].sendMode).toBe("plaintext");
    });

    it("should drop the sealed request of an earlier attempt when the user agrees", async () => {
      const encrypted = (on: boolean) => useDMStore.setState({
        channels: [{ id: "d1", e2ee_enabled: on, other_user: { id: "bob" } } as DMChannelWithUser],
      });
      encrypted(true);
      dmCrypto.encryptDMMessage.mockResolvedValue([]);
      dmApi.sendEncryptedDMMessage.mockResolvedValue({ success: false, httpStatus: 0 });
      dmApi.sendDMMessage.mockResolvedValue({ success: false, httpStatus: 0 });
      await useDMStore.getState().sendMessage("d1", "secret");
      await flush();
      expect(dmApi.sendEncryptedDMMessage).toHaveBeenCalledTimes(1);

      encrypted(false);
      useDMStore.getState().retryPending(pendingIn("d1")[0].nonce);
      await flush();
      useConfirmStore.getState().confirm();
      await flush();
      expect(dmApi.sendEncryptedDMMessage).toHaveBeenCalledTimes(1);
      expect(dmApi.sendDMMessage).toHaveBeenCalledTimes(1);
    });

    it("should not go out for an account that signed in while the question was open", async () => {
      leftover("dm");
      useDMStore.getState().retryPending("old");
      await flush();
      useAuthStore.setState({ user: { id: "other" } as never });
      useConfirmStore.getState().confirm();
      await flush();
      expect(dmApi.sendDMMessage).not.toHaveBeenCalled();
      expect(pendingIn("d1")[0].sendMode).toBe("e2ee");
    });
  });

  it("does not restore a deleted channel message from a late HTTP confirmation", async () => {
    const response = deferred<unknown>();
    messageApi.sendMessage.mockReturnValueOnce(response.promise);
    const messages = useMessageStore.getState();
    await messages.sendMessage("c1", "hi");
    await flush();
    const message = stored("m1", sentNonce(0));
    messages.handleMessageCreate(message);
    messages.handleMessageDelete(message);
    response.resolve({ success: true, data: message });
    await flush();
    expect(channelIds()).toEqual([]);
  });

  it("does not apply a result belonging to an aborted session", async () => {
    const response = deferred<unknown>();
    messageApi.sendMessage.mockReturnValueOnce(response.promise);
    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();
    resetOutbox();
    response.resolve({ success: true, data: stored("m1", sentNonce(0)) });
    await flush();
    expect(channelIds()).toEqual([]);
  });
});

describe("optimistic channel send", () => {
  it("should show the message as pending before the server answers", async () => {
    messageApi.sendMessage.mockReturnValue(new Promise(() => {}));

    const queued = await useMessageStore.getState().sendMessage("c1", "hi");

    expect(queued).toBe(true);
    expect(pendingIn("c1").map((p) => p.content)).toEqual(["hi"]);
    expect(pendingIn("c1")[0].status).toBe("sending");
  });

  it("should replace the pending copy with the stored message when the response arrives", async () => {
    messageApi.sendMessage.mockImplementation(async (...args: unknown[]) => ({
      success: true, data: stored("m1", args[7] as string),
    }));

    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();

    expect(pendingIn("c1")).toEqual([]);
    expect(channelIds()).toEqual(["m1"]);
  });

  it("should keep one copy when the echo arrives before the response", async () => {
    const response = deferred<unknown>();
    messageApi.sendMessage.mockReturnValue(response.promise);
    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();
    const nonce = sentNonce(0);

    useMessageStore.getState().handleMessageCreate(stored("m1", nonce));
    expect(pendingIn("c1")).toEqual([]);

    response.resolve({ success: true, data: stored("m1", nonce) });
    await flush();
    expect(channelIds()).toEqual(["m1"]);
  });

  it("should not let another user's message settle this device's pending send", async () => {
    messageApi.sendMessage.mockReturnValue(new Promise(() => {}));
    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();

    useMessageStore.getState().handleMessageCreate(stored("x1", sentNonce(0), { user_id: "mallory" }));

    expect(pendingIn("c1")).toHaveLength(1);
  });

  it("should retry a lost send under the same nonce", async () => {
    messageApi.sendMessage.mockResolvedValueOnce({ success: false, httpStatus: 0, error: "Network request failed" });
    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();
    expect(pendingIn("c1")[0]).toMatchObject({ status: "failed", failure: "transient" });

    messageApi.sendMessage.mockImplementationOnce(async (...args: unknown[]) => ({
      success: true, data: stored("m1", args[7] as string),
    }));
    useMessageStore.getState().retryPending(pendingIn("c1")[0].nonce);
    await flush();

    expect(sentNonce(1)).toBe(sentNonce(0));
    expect(channelIds()).toEqual(["m1"]);
    expect(pendingIn("c1")).toEqual([]);
  });

  it("should rebuild a refused send on retry, and repeat a lost one exactly", async () => {
    const { encryptChannelMessage } = await import("../crypto/channelEncryption");
    vi.mocked(encryptChannelMessage).mockResolvedValue({ distributionId: "dist" } as never);
    useServerStore.setState({ servers: [{ id: "s1", e2ee_enabled: true }] as never });
    messageApi.sendEncryptedMessage
      .mockResolvedValueOnce({ success: false, httpStatus: 0 })
      .mockResolvedValueOnce({ success: false, httpStatus: 400, code: "encryption_not_available" })
      .mockResolvedValueOnce({ success: false, httpStatus: 0 });

    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();
    const nonce = pendingIn("c1")[0].nonce;
    useMessageStore.getState().retryPending(nonce); // lost before: same request again
    await flush();
    useMessageStore.getState().retryPending(nonce); // refused before: built afresh
    await flush();

    expect(encryptChannelMessage).toHaveBeenCalledTimes(2);
  });

  it("should fail a send that gets no answer within the timeout, and abort its request", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    messageApi.sendMessage.mockImplementation((...args: unknown[]) => {
      signal = (args[5] as { signal: AbortSignal }).signal;
      return new Promise(() => {});
    });

    await useMessageStore.getState().sendMessage("c1", "hi");
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);

    expect(signal?.aborted).toBe(true);
    expect(pendingIn("c1")[0]).toMatchObject({ status: "failed", failure: "transient" });
  });

  it("should not toast a transient failure — the bubble shows it", async () => {
    messageApi.sendMessage.mockResolvedValue({ success: false, httpStatus: 503, error: "unavailable" });

    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();

    expect(toast).not.toHaveBeenCalled();
  });

  it("should send a conversation's messages one after another", async () => {
    const first = deferred<unknown>();
    messageApi.sendMessage.mockReturnValueOnce(first.promise);
    messageApi.sendMessage.mockImplementationOnce(async (...args: unknown[]) => ({
      success: true, data: stored("m2", args[7] as string),
    }));

    await useMessageStore.getState().sendMessage("c1", "one");
    await useMessageStore.getState().sendMessage("c1", "two");
    await flush();
    expect(messageApi.sendMessage).toHaveBeenCalledTimes(1);

    first.resolve({ success: true, data: stored("m1", sentNonce(0)) });
    await flush();
    await flush();

    expect(messageApi.sendMessage).toHaveBeenCalledTimes(2);
    expect(channelIds()).toEqual(["m1", "m2"]);
  });

  it("should give a held copy that could not be decrypted the content the confirmation brings", async () => {
    useMessageStore.setState({ messagesByChannel: { c1: [stored("m1", "n", { content: null })] } });

    useMessageStore.getState().handleMessageCreate(stored("m1", "n", { content: "hello" }));

    expect(useMessageStore.getState().messagesByChannel["c1"][0].content).toBe("hello");
  });

  it("should take the files a later copy brings when a retry was answered before they were stored", () => {
    // The retry's answer: the first request was still storing the files, so it came without them.
    useMessageStore.getState().handleMessageCreate(stored("m1", "n", { content: "pic", attachments: [] }));

    // The first request's broadcast, once the files were in.
    useMessageStore.getState().handleMessageCreate(stored("m1", "n", { content: "pic", attachments: [{ id: "a1" }] as never }));

    const [held] = useMessageStore.getState().messagesByChannel["c1"];
    expect(held.attachments.map((a) => a.id)).toEqual(["a1"]);
    expect(held.content).toBe("pic");
  });

  it("should keep the held copy when the later one brings nothing more", () => {
    useMessageStore.getState().handleMessageCreate(stored("m1", "n", { content: "kept", attachments: [] }));

    useMessageStore.getState().handleMessageCreate(stored("m1", "n", { content: "other", attachments: [] }));

    expect(useMessageStore.getState().messagesByChannel["c1"][0].content).toBe("kept");
  });

  it("should queue nothing when the server's encryption state is unknown", async () => {
    useServerStore.setState({ servers: [{ id: "s1" }] as never });

    const queued = await useMessageStore.getState().sendMessage("c1", "hi");

    expect(queued).toBe(false);
    expect(pendingIn("c1")).toEqual([]);
    expect(messageApi.sendMessage).not.toHaveBeenCalled();
  });
});

describe("retrying after a reconnect", () => {
  it("should retry transient text failures and leave rejected ones and files to the user", async () => {
    messageApi.sendMessage
      .mockResolvedValueOnce({ success: false, httpStatus: 0 }) // text, lost
      .mockResolvedValueOnce({ success: false, httpStatus: 403, error: "forbidden" }) // text, refused
      .mockResolvedValueOnce({ success: false, httpStatus: 0 }); // file, lost
    await useMessageStore.getState().sendMessage("c1", "lost");
    await useMessageStore.getState().sendMessage("c1", "refused");
    await useMessageStore.getState().sendMessage("c1", "file", [new File(["x"], "a.txt")]);
    await flush();
    await flush();
    expect(pendingIn("c1").map((p) => p.status)).toEqual(["failed", "failed", "failed"]);

    messageApi.sendMessage.mockResolvedValue({ success: false, httpStatus: 0 });
    useMessageStore.getState().retryFailedSends();
    await flush();

    expect(messageApi.sendMessage).toHaveBeenCalledTimes(4);
    expect(messageApi.sendMessage.mock.calls[3][2]).toBe("lost");
  });
});

describe("failure classes", () => {
  it.each([
    [0, "transient"], [undefined, "transient"], [408, "transient"], [502, "transient"],
    // Told "too fast" at the time; going out by itself at some later reconnect would surprise.
    [429, "rejected"], [403, "rejected"], [400, "rejected"],
  ])("should classify HTTP %s as %s", (status, want) => {
    expect(classifyFailure(status)).toBe(want);
  });
});

describe("waiting for delivery", () => {
  it("should resolve true only once the server stored the message", async () => {
    dmApi.sendDMMessage.mockResolvedValueOnce({ success: false, httpStatus: 0 });
    expect(await useDMStore.getState().sendMessageAndWait("d1", "invite")).toBe(false);
    expect(pendingIn("d1")[0].status).toBe("failed");

    dmApi.sendDMMessage.mockImplementationOnce(async (...args: unknown[]) => ({
      success: true,
      data: { id: "m1", dm_channel_id: "d1", user_id: "me", content: "invite", client_nonce: args[6] } as DMMessage,
    }));
    expect(await useDMStore.getState().sendMessageAndWait("d1", "invite")).toBe(true);
  });
});

describe("cancel and sign-out", () => {
  it("should drop a message whose upload the user cancelled, not mark it failed", async () => {
    messageApi.sendMessage.mockImplementation((...args: unknown[]) => {
      const { signal } = args[5] as { signal: AbortSignal };
      return new Promise((resolve) => signal.addEventListener("abort", () =>
        resolve({ success: false, httpStatus: 0, code: "UPLOAD_ABORTED" })));
    });
    await useMessageStore.getState().sendMessage("c1", "pic", [new File(["x"], "a.png", { type: "image/png" })]);
    await flush();

    useMessageStore.getState().discardPending(pendingIn("c1")[0].nonce);
    await flush();

    expect(pendingIn("c1")).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local");
  });

  it("should leave nothing queued for the next account after sign-out", async () => {
    messageApi.sendMessage.mockResolvedValue({ success: false, httpStatus: 0 });
    await useMessageStore.getState().sendMessage("c1", "hi");
    await flush();

    resetOutbox();
    useMessageStore.getState().retryFailedSends();
    await flush();

    expect(pendingIn("c1")).toEqual([]);
    expect(messageApi.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("encrypted DM own echo", () => {
  const dmEcho = (id: string, nonce: string): DMMessage =>
    ({
      id, dm_channel_id: "d1", user_id: "me", content: null, client_nonce: nonce, author: me,
      encryption_version: 1, ciphertext: "[]", sender_device_id: "dev1", created_at: "2026-10-21T10:00:00Z",
    }) as DMMessage;

  beforeEach(() => {
    useDMStore.setState({
      channels: [{ id: "d1", e2ee_enabled: true, other_user: { id: "bob" } } as DMChannelWithUser],
    });
    dmCrypto.encryptDMMessage.mockResolvedValue([]);
    dmApi.sendEncryptedDMMessage.mockReturnValue(new Promise(() => {}));
  });

  it("does not reinsert or recache a deleted DM when HTTP completes after the echo", async () => {
    const response = deferred<unknown>();
    dmApi.sendEncryptedDMMessage.mockReturnValueOnce(response.promise);
    const dm = useDMStore.getState();
    await dm.sendMessage("d1", "secret");
    await flush();
    const message = dmEcho("m1", pendingIn("d1")[0].nonce);
    await handleDMEvent({ op: "dm_message_create", d: message } as never);
    dm.handleDMMessageDelete(message);
    response.resolve({ success: true, data: message });
    await flush();
    expect(dmCrypto.persistSentPlaintext).not.toHaveBeenCalled();
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([]);
    expect(useDMStore.getState().channels[0].last_message).toBeUndefined();
  });

  it("keeps a delete that arrives while the sender cache write is pending", async () => {
    const saving = deferred<void>();
    dmCrypto.persistSentPlaintext.mockReturnValueOnce(saving.promise);
    dmApi.sendEncryptedDMMessage.mockImplementationOnce(async (...args: unknown[]) => ({
      success: true, data: dmEcho("m1", args[8] as string),
    }));
    const dm = useDMStore.getState();
    await dm.sendMessage("d1", "secret");
    await flush();
    expect(dmCrypto.persistSentPlaintext).toHaveBeenCalledOnce();
    dm.handleDMMessageDelete({ id: "m1", dm_channel_id: "d1" });
    saving.resolve();
    await flush();
    expect(useDMStore.getState().messagesByChannel.d1).toEqual([]);
    expect(pendingIn("d1")).toEqual([]);
  });

  it("should give each own echo its own text even when they arrive out of order", async () => {
    await useDMStore.getState().sendMessage("d1", "first");
    await useDMStore.getState().sendMessage("d1", "second");
    await flush();
    const [first, second] = pendingIn("d1").map((p) => p.nonce);

    // Matched on the nonce each echo carries, not on arrival order: a retry whose first attempt
    // already landed produces no echo, and an order-based match then shifts every later text.
    await handleDMEvent({ op: "dm_message_create", d: dmEcho("m2", second) } as never);
    await handleDMEvent({ op: "dm_message_create", d: dmEcho("m1", first) } as never);

    const byId = Object.fromEntries((useDMStore.getState().messagesByChannel["d1"] ?? []).map((m) => [m.id, m.content]));
    expect(byId).toEqual({ m2: "second", m1: "first" });
    expect(dmCrypto.decryptDMMessage).not.toHaveBeenCalled();
  });

  it("should persist the text before the pending copy goes", async () => {
    let nonce = "";
    dmApi.sendEncryptedDMMessage.mockImplementation(async (...args: unknown[]) => {
      nonce = args[8] as string;
      return { success: true, data: { ...dmEcho("m1", nonce), content: null } };
    });
    // Read, not asserted, inside the write: the store swallows a failing write, so an expect
    // thrown there would vanish.
    let pendingDuringWrite = false;
    dmCrypto.persistSentPlaintext.mockImplementation(async () => {
      pendingDuringWrite = useOutboxStore.getState().find(nonce) !== undefined;
    });

    await useDMStore.getState().sendMessage("d1", "secret");
    await flush();

    // Still pending while the write ran: an echo landing then still found its text.
    expect(pendingDuringWrite).toBe(true);
    expect(dmCrypto.persistSentPlaintext).toHaveBeenCalledWith("m1", "d1", "secret", undefined, expect.any(String), "me");
    expect(useDMStore.getState().messagesByChannel["d1"].map((m) => m.content)).toEqual(["secret"]);
    expect(pendingIn("d1")).toEqual([]);
  });
});

describe("stickers", () => {
  const sticker = { id: "st1", file_url: "/f/st1?sig=1", width: 100, height: 80, animated: false };
  // sticker_id is the 9th argument of the channel send and the 8th of the DM one; the nonce comes right before it.
  const sends = {
    channel: { id: "c1", api: messageApi.sendMessage, at: 8, send: (reply?: string) => useMessageStore.getState().sendSticker("c1", sticker, reply),
      retry: () => useMessageStore.getState().retryFailedSends() },
    dm: { id: "d1", api: dmApi.sendDMMessage, at: 7, send: (reply?: string) => useDMStore.getState().sendSticker("d1", sticker, reply),
      retry: () => useDMStore.getState().retryFailedSends() },
  };

  it.each(["channel", "dm"] as const)("should repeat the same sticker under the same nonce after a lost answer (%s)", async (kind) => {
    const { id, api, at, send, retry } = sends[kind];
    api.mockResolvedValueOnce({ success: false, httpStatus: 0 });
    expect(await send("parent")).toBe(true);
    expect(pendingIn(id)[0]).toMatchObject({ sticker, content: "", replyToId: "parent", sendMode: "plaintext" });
    await flush();
    const nonce = pendingIn(id)[0].nonce;
    api.mockResolvedValueOnce({ success: true, data: { ...stored("m1", nonce), dm_channel_id: "d1", sticker } });
    retry();
    await flush();
    expect(api.mock.calls.map((call) => [call[at - 1], call[at]])).toEqual([[nonce, "st1"], [nonce, "st1"]]);
    expect(pendingIn(id)).toEqual([]);
  });

  it.each(["channel", "dm"] as const)("should not name a sticker in a text send (%s)", async (kind) => {
    const { api, at } = sends[kind];
    api.mockResolvedValue({ success: false, httpStatus: 0 });
    if (kind === "channel") await useMessageStore.getState().sendMessage("c1", "hi");
    else await useDMStore.getState().sendMessage("d1", "hi");
    await flush();
    expect(api.mock.calls[0][at]).toBeUndefined();
  });

  it.each(["channel", "dm"] as const)("should say why and wait for the user when it left their packs meanwhile (%s)", async (kind) => {
    const { id, api, send, retry } = sends[kind];
    api.mockResolvedValue({ success: false, httpStatus: 400, code: "sticker_unavailable" });
    await send();
    await flush();
    expect(toast).toHaveBeenCalledWith("error", "chat:stickerUnavailable");
    expect(pendingIn(id)[0]).toMatchObject({ status: "failed", failure: "rejected" });
    retry();
    await flush();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it.each(["channel", "dm"] as const)("should never go into an encrypted conversation, not even when it is encrypted while waiting (%s)", async (kind) => {
    const { id, api, send, retry } = sends[kind];
    api.mockResolvedValue({ success: false, httpStatus: 0 });
    await send();
    await flush();
    useServerStore.setState({ servers: [{ id: "s1", e2ee_enabled: true }] as never });
    useDMStore.setState((s) => ({ channels: s.channels.map((ch) => ({ ...ch, e2ee_enabled: true })) }));
    retry();
    await flush();
    expect(await send()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("error", "chat:stickerNotEncrypted");
    expect(api).toHaveBeenCalledTimes(1);
    expect(messageApi.sendEncryptedMessage).not.toHaveBeenCalled();
    expect(dmApi.sendEncryptedDMMessage).not.toHaveBeenCalled();
    expect(pendingIn(id)).toHaveLength(1);
  });

  it("should count as used when the user's own message arrives, from any of their devices", async () => {
    const { useStickerStore } = await import("./stickerStore");
    const used = vi.fn();
    useStickerStore.setState({ used });
    const message = { ...stored("m1", ""), client_nonce: undefined, sticker };
    useMessageStore.getState().handleMessageCreate(message as never);
    useDMStore.getState().handleDMMessageCreate({ ...message, id: "m2", dm_channel_id: "d1", created_at: "2026-12-28T10:00:00Z" } as never);
    useMessageStore.getState().handleMessageCreate({ ...message, id: "m3", user_id: "bob" } as never);
    expect(used.mock.calls).toEqual([["st1"], ["st1"]]);
  });
});
