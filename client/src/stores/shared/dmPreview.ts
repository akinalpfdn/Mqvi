import type { DMChannelWithUser, DMMessage, DMPreview } from "../../types";
import type { MentionMember } from "../../utils/mentions";
import { plainText } from "../../utils/messageText";

/** How much of a message a preview holds, here and from the server. */
const PREVIEW_LENGTH = 140;

function kindForFile(mime?: string | null): DMPreview["kind"] {
  const family = mime?.split("/")[0];
  return family === "audio" || family === "image" || family === "video" ? family : "file";
}

/** Project the already decoded message. Never open an envelope or enter a conversation here. */
export function previewOf(message: DMMessage): DMPreview {
  const base = { decrypted: message.encryption_version === 1, id: message.id, user_id: message.user_id, edited_at: message.edited_at };
  if (message.encryption_version === 1 && message.content == null) return { ...base, kind: "encrypted" };
  if (message.message_type === "call") return { ...base, kind: "call", call_meta: message.call_meta };
  if (message.sticker) return { ...base, kind: "text", content: message.content ?? "", sticker: true };
  const content = message.content?.trim().replace(/\s+/g, " ");
  if (content) return { ...base, kind: "text", content: Array.from(content).slice(0, PREVIEW_LENGTH).join("") };
  const file = message.attachments?.[0];
  const key = message.e2ee_file_keys?.[0];
  if (key || file) return { ...base, kind: kindForFile(key?.mimeType ?? file?.mime_type) };
  return { ...base, kind: "message" };
}

/** A text preview on one line, with names. The cut can fall inside a mention: the piece left of it says nothing. */
export function previewLine(content: string, people: readonly MentionMember[]): string {
  const whole = Array.from(content).length < PREVIEW_LENGTH ? content : content.replace(/<(@&?[a-z0-9]*)?$/i, "");
  return plainText(whole, people, []).replace(/\s+/g, " ").trim();
}

/** The shell cache must not become a second message archive. Keep only a revision to match
 * against the conversation cache, which has its own retention and encryption rules. */
export function withoutPreviewBody(channel: DMChannelWithUser): DMChannelWithUser {
  const p = channel.last_message;
  if (!p) return channel;
  const kind = p.decrypted || p.kind === "encrypted" ? "encrypted" : "message";
  return { ...channel, last_message: { id: p.id, user_id: p.user_id, edited_at: p.edited_at, kind } };
}

export function resolvePreview(channel: DMChannelWithUser, latest?: DMMessage): DMPreview | undefined {
  const summary = channel.last_message;
  if (summary && summary.kind !== "encrypted" && summary.kind !== "message") return summary;
  if (!latest || latest.dm_channel_id !== channel.id || !channel.last_message_at ||
      Date.parse(latest.created_at) !== Date.parse(channel.last_message_at)) return summary;
  // The server stores creation time in seconds. Identity and edit revision disambiguate ties.
  if (summary && (summary.id !== latest.id || summary.edited_at !== latest.edited_at ||
      summary.user_id !== latest.user_id || (summary.kind === "encrypted" && latest.encryption_version !== 1))) return summary;
  return previewOf(latest);
}
