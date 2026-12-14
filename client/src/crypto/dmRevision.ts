import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { DMMessage } from "../types";
import type { CachedDecryptedMessage } from "./types";

// Edits in the same second share edited_at. The encrypted envelope changes on every edit.
export function envelopeHash(ciphertext: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(ciphertext)));
}

export function matchesDMRevision(cached: CachedDecryptedMessage, msg: DMMessage): boolean {
  if (cached.dmChannelId !== msg.dm_channel_id || !msg.ciphertext) return false;
  // Existing unedited history has no digest and its ratchet key is already spent.
  return cached.envelopeHash ? cached.envelopeHash === envelopeHash(msg.ciphertext) : !msg.edited_at;
}
