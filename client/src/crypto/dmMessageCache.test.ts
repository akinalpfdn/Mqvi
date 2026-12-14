/**
 * A received DM's ratchet key may already be spent. Preserve readable text
 * and attachment keys across cache hits and upgrades of legacy edits.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DMMessage } from "../types";

import { envelopeHash } from "./dmRevision";

const decrypt = vi.hoisted(() => vi.fn());
vi.mock("./signalProtocol", async (load) => ({
  ...(await load<typeof import("./signalProtocol")>()), decryptMessage: decrypt,
}));

const keyStorage = vi.hoisted(() => ({
  removeCachedMessage: vi.fn(async () => {}),
  getMetadata: vi.fn(async () => []),
  getCachedDecryptedMessage: vi.fn(),
  cacheDecryptedMessage: vi.fn(async () => {}),
  cacheDecryptedMessages: vi.fn(async () => {}),
}));
vi.mock("./keyStorage", () => keyStorage);

const { decryptDMMessages, isCacheable, persistSentPlaintext } = await import("./dmEncryption");
const { useE2EEStore } = await import("../stores/e2eeStore");

const fileKeys = [{ key: "k", iv: "iv", filename: "a.png", mimeType: "image/png", originalSize: 3, digest: "d" }];

beforeEach(() => {
  vi.clearAllMocks();
  useE2EEStore.setState({ initStatus: "ready", localDeviceId: "dev1" });
});

describe("DM message cache", () => {
  it("should give a message read from the cache its attachment keys", async () => {
    keyStorage.getCachedDecryptedMessage.mockResolvedValue({
      messageId: "m1", channelId: "", dmChannelId: "d1", content: "", timestamp: 1, fileKeys,
    });
    const raw = { id: "m1", dm_channel_id: "d1", user_id: "bob", encryption_version: 1, ciphertext: "[]", sender_device_id: "x" } as DMMessage;

    const [msg] = await decryptDMMessages([raw]);

    expect(msg.e2ee_file_keys).toEqual(fileKeys);
  });

  const legacy = { messageId: "m", dmChannelId: "d", channelId: "", content: "saved", timestamp: 1, fileKeys };
  const edited = { id: "m", dm_channel_id: "d", user_id: "bob", encryption_version: 1,
    ciphertext: JSON.stringify([{ recipient_device_id: "dev1", ciphertext: "{}" }]),
    sender_device_id: "other", edited_at: "2026-01-01" } as DMMessage;

  it.each(["own", "spent", "null"])("preserves a legacy edit when decryption cannot recover it (%s)", async (kind) => {
    keyStorage.getCachedDecryptedMessage.mockResolvedValue(legacy);
    if (kind === "spent") decrypt.mockRejectedValueOnce(new Error("spent"));
    if (kind === "null") decrypt.mockResolvedValueOnce(null);
    const raw = kind === "own" ? { ...edited, ciphertext: "[]", sender_device_id: "dev1" } : edited;
    const [message] = await decryptDMMessages([raw]);
    expect(message).toMatchObject({ content: "saved", e2ee_file_keys: fileKeys });
    expect(keyStorage.removeCachedMessage).not.toHaveBeenCalled();
    expect(keyStorage.cacheDecryptedMessages).not.toHaveBeenCalled();
  });

  it("only associates a digest with a successfully decrypted revision", async () => {
    keyStorage.getCachedDecryptedMessage.mockResolvedValue(legacy);
    decrypt.mockResolvedValueOnce("updated");
    const [message] = await decryptDMMessages([edited]);
    expect(message.content).toBe("updated");
    expect(keyStorage.removeCachedMessage).not.toHaveBeenCalled();
    expect(keyStorage.cacheDecryptedMessages).toHaveBeenCalledWith([
      expect.objectContaining({ content: "updated", envelopeHash: envelopeHash(edited.ciphertext ?? ""), fileKeys }),
    ]);
  });

  it("keeps an old outgoing edit without a conversation ID private when there is no envelope", async () => {
    keyStorage.getCachedDecryptedMessage.mockResolvedValue({ ...legacy, dmChannelId: "" });
    const [message] = await decryptDMMessages([{ ...edited, ciphertext: "[]", sender_device_id: "dev1" }]);
    expect(message.content).toBeNull();
    expect(message.e2ee_file_keys).toBeUndefined();
    expect(keyStorage.removeCachedMessage).not.toHaveBeenCalled();
    expect(keyStorage.cacheDecryptedMessages).not.toHaveBeenCalled();
  });

  it.each([{ dmChannelId: "elsewhere" }, { senderId: "different" }, { messageId: "other" }])(
    "preserves but never displays an unverified legacy record %o", async (change) => {
      keyStorage.getCachedDecryptedMessage.mockResolvedValue({ ...legacy, ...change });
      const [message] = await decryptDMMessages([edited]);
      expect(decrypt).not.toHaveBeenCalled();
      expect(message.content).toBeNull();
      expect(message.e2ee_file_keys).toBeUndefined();
      expect(keyStorage.removeCachedMessage).not.toHaveBeenCalled();
    }
  );

  it("does not restore a legacy copy after the read was superseded", async () => {
    keyStorage.getCachedDecryptedMessage.mockResolvedValue(legacy);
    let current = true;
    decrypt.mockImplementationOnce(async () => { current = false; return null; });
    const [message] = await decryptDMMessages([edited], () => current);
    expect(message.content).toBeNull();
    expect(keyStorage.removeCachedMessage).not.toHaveBeenCalled();
  });

  it("rejects stale text and keys after a missed edit even in the same second", async () => {
    const cached = { messageId: "m", dmChannelId: "d", envelopeHash: "old", content: "old", timestamp: 1, fileKeys };
    keyStorage.getCachedDecryptedMessage.mockResolvedValue(cached);
    const raw = { id: "m", dm_channel_id: "d", user_id: "bob", encryption_version: 1,
      ciphertext: "[]", sender_device_id: "x", edited_at: "2026-01-01" } as DMMessage;
    const [msg] = await decryptDMMessages([raw]);
    expect(msg.content).toBeNull();
    expect(msg.e2ee_file_keys).toBeUndefined();
    expect(keyStorage.removeCachedMessage).toHaveBeenCalledWith("m", cached);
  });

  it("should cache an attachment-only message, not only one with text", () => {
    expect(isCacheable({ content: "", file_keys: fileKeys })).toBe(true);
    expect(isCacheable({ content: "hi" })).toBe(true);
    expect(isCacheable({ content: "" })).toBe(false);
  });

  it("should persist a sent message's attachment keys with its text", async () => {
    await persistSentPlaintext("m1", "d1", "caption", fileKeys);

    expect(keyStorage.cacheDecryptedMessage).toHaveBeenCalledWith(expect.objectContaining({ messageId: "m1", fileKeys }));
  });
});
