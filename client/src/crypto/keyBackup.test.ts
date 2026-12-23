/**
 * Round-trip fidelity for the E2EE key backup.
 *
 * This is the one crypto path where a bug costs the user everything rather than one message: the
 * backup is what carries their identity, sessions and decrypted history onto a new device. A
 * category that is collected but not restored, or a value mangled through base64, is invisible
 * until someone actually migrates — and by then the old device may be gone.
 *
 * Drives the real keyBackup code against an in-memory stand-in for IndexedDB, the same approach
 * ratchetConcurrency.test.ts uses.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { must } from "../test/must";
import type { CachedDecryptedMessage } from "./types";

type Store = {
  identity: { publicKey: Uint8Array; privateKey: Uint8Array } | null;
  signing: { publicKey: Uint8Array; privateKey: Uint8Array } | null;
  registration: { registrationId: number; deviceId: string; userId: string } | null;
  signedPreKeys: unknown[];
  preKeys: unknown[];
  sessions: unknown[];
  senderKeys: unknown[];
  trustedIdentities: unknown[];
  cachedMessages: unknown[];
  metadata: Map<string, unknown>;
};

const store: Store = emptyStore();

function emptyStore(): Store {
  return {
    identity: null,
    signing: null,
    registration: null,
    signedPreKeys: [],
    preKeys: [],
    sessions: [],
    senderKeys: [],
    trustedIdentities: [],
    cachedMessages: [],
    metadata: new Map(),
  };
}

vi.mock("./keyStorage", () => ({
  getIdentityKeyPair: vi.fn(async () => store.identity),
  getSigningKeyPair: vi.fn(async () => store.signing),
  getRegistrationData: vi.fn(async () => store.registration),
  getAllSignedPreKeys: vi.fn(async () => store.signedPreKeys),
  getAllPreKeys: vi.fn(async () => store.preKeys),
  getAllSessions: vi.fn(async () => store.sessions),
  getAllSenderKeys: vi.fn(async () => store.senderKeys),
  getAllTrustedIdentities: vi.fn(async () => store.trustedIdentities),
  getAllCachedMessages: vi.fn(async () => store.cachedMessages),
  getMetadata: vi.fn(async (k: string) => store.metadata.get(k) ?? null),
}));

const { createBackup, openBackup } = await import("./keyBackup");

/** Distinguishable bytes, so a value landing in the wrong field is visible rather than plausible. */
function bytes(seed: number, len = 32): Uint8Array {
  return Uint8Array.from({ length: len }, (_, i) => (seed * 31 + i) % 256);
}

/**
 * Compare by content, not by object identity. Under jsdom a Uint8Array built inside the module and
 * one built by the test come from different realms, so toEqual reports them unequal while printing
 * "no visual difference" — a false failure that says nothing about the bytes.
 */
function plain(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (v instanceof Uint8Array ? Array.from(v) : v))
  );
}

function seedEverything(): void {
  store.identity = { publicKey: bytes(1), privateKey: bytes(2) };
  store.signing = { publicKey: bytes(3), privateKey: bytes(4) };
  store.registration = { registrationId: 4242, deviceId: "device-1", userId: "user-1" };
  store.signedPreKeys = [
    { id: 7, publicKey: bytes(5), privateKey: bytes(6), signature: bytes(7, 64), createdAt: 1111 },
  ];
  store.preKeys = [{ id: 11, publicKey: bytes(8), privateKey: bytes(9) }];
  store.senderKeys = [{
    channelId: "c1", senderUserId: "peer", senderDeviceId: "d1", distributionId: "dist", iteration: 3, createdAt: 2222,
    chainKey: bytes(10), initialChainKey: bytes(11), publicSigningKey: bytes(12),
  }];
  store.trustedIdentities = [
    { userId: "peer", deviceId: "d1", identityKey: bytes(13), firstSeen: 3333, verified: true },
  ];
  store.metadata.set("nextPrekeyId", 99);
}

beforeEach(() => {
  Object.assign(store, emptyStore());
});

describe("key backup", () => {
  it("should restore every field exactly as it was backed up", async () => {
    seedEverything();
    const backup = await createBackup("correct horse battery staple");

    const keys = must(await openBackup(backup, "correct horse battery staple"), "opened backup");

    expect(plain(keys)).toEqual(plain({
      identity: store.identity,
      signing: store.signing,
      // Stamped fresh: this device's registration begins now, and nothing reads the old one.
      registration: { ...store.registration, createdAt: keys.registration.createdAt },
      signedPreKeys: store.signedPreKeys,
      preKeys: store.preKeys,
      senderKeys: store.senderKeys,
      trustedIdentities: store.trustedIdentities,
      messages: [],
      nextPrekeyId: 99,
    }));
  });

  it("should carry the attachment keys of cached messages", async () => {
    seedEverything();
    const fileKeys = [{ key: "k", iv: "iv", filename: "a.png", mimeType: "image/png", originalSize: 3, digest: "d" }];
    store.cachedMessages = [
      { messageId: "m1", channelId: "", dmChannelId: "d1", content: "", timestamp: 1, fileKeys },
    ];

    const backup = await createBackup("correct horse battery staple");
    const keys = await openBackup(backup, "correct horse battery staple");

    // Without them a restored attachment-only message is undecryptable bytes.
    expect(keys?.messages).toEqual([expect.objectContaining({ messageId: "m1", fileKeys })]);
  });

  it("should carry every field of a cached message", async () => {
    seedEverything();
    // Required<>: a field added to the cache but not to the backup fails here.
    const row: Required<CachedDecryptedMessage> = {
      messageId: "m1", channelId: "", dmChannelId: "d1", content: "edited", timestamp: 1, senderId: "peer",
      envelopeHash: "hash", editedAt: "2026-12-01T10:00:00Z",
      fileKeys: [{ key: "k", iv: "iv", filename: "a.png", mimeType: "image/png", originalSize: 3, digest: "d" }],
    };
    store.cachedMessages = [row];

    const backup = await createBackup("correct horse battery staple");
    const keys = await openBackup(backup, "correct horse battery staple");

    expect(keys?.messages).toEqual([row]);
  });

  it("should refuse a wrong password", async () => {
    seedEverything();
    const backup = await createBackup("the real password");

    expect(await openBackup(backup, "not the real password")).toBeNull();
  });

  it("should refuse a tampered payload", async () => {
    seedEverything();
    const backup = await createBackup("pw");

    // Flip one byte of ciphertext. GCM's tag must catch it.
    const raw = atob(backup.encryptedData);
    const tampered = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    tampered[0] ^= 0xff;
    const corrupt = { ...backup, encryptedData: btoa(String.fromCharCode(...tampered)) };

    expect(await openBackup(corrupt, "pw")).toBeNull();
  });

  it("should produce a different ciphertext each time for the same input", async () => {
    seedEverything();

    const a = await createBackup("pw");
    const b = await createBackup("pw");

    // Fresh salt and nonce per backup. Reusing either would leak that two backups are identical,
    // and a repeated GCM nonce under one key is a break, not a smell.
    expect(a.salt).not.toBe(b.salt);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.encryptedData).not.toBe(b.encryptedData);
  });

  it("should refuse to back up a device that has no keys", async () => {
    // Backing up an uninitialised device would write an empty backup over a good one.
    await expect(createBackup("pw")).rejects.toThrow();
  });
});
