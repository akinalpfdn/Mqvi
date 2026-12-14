import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { DMMessage } from "../types";
import type { CachedDecryptedMessage } from "./types";

// Edits in the same second share edited_at. The encrypted envelope changes on every edit.
export function envelopeHash(ciphertext: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(ciphertext)));
}

export function dmCacheRevision(cached: CachedDecryptedMessage, msg: DMMessage) {
  if (!msg.ciphertext || cached.channelId || cached.messageId !== msg.id ||
      (cached.senderId && cached.senderId !== msg.user_id)) return "unrelated";
  // Some older outgoing edits were saved without their conversation ID.
  // Only fresh decryption can associate those records with a conversation.
  if (!cached.dmChannelId) return "unscoped";
  if (cached.dmChannelId !== msg.dm_channel_id) return "unrelated";
  // A pre-upgrade edit has no revision proof. It can still be the only readable copy.
  if (!cached.envelopeHash) return msg.edited_at ? "legacy" : "match";
  return cached.envelopeHash === envelopeHash(msg.ciphertext) ? "match" : "stale";
}

export function matchesDMRevision(cached: CachedDecryptedMessage, msg: DMMessage): boolean {
  return dmCacheRevision(cached, msg) === "match";
}
