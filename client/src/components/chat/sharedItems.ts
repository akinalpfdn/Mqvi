import type { ChatAttachment, ChatMessage } from "../../hooks/useChatContext";
import { resolveMime } from "../../hooks/useAttachmentViewer";
import type { EncryptedFileMeta } from "../../crypto/fileEncryption";

export const sharedTabs = ["sharedMedia", "sharedLinks", "sharedFiles"] as const;
export type SharedTab = typeof sharedTabs[number];

export type SharedFile = {
  attachment: ChatAttachment;
  fileMeta?: EncryptedFileMeta;
  mime: string;
  name: string;
};
type Item = { id: string; messageId: string; author: string } & (
  { file: SharedFile } | { host: string }
);

export type SourceMessage = Pick<ChatMessage, "id" | "user_id" | "author" | "message_type" | "created_at"
  | "content" | "attachments" | "encryption_version" | "e2ee_file_keys">;

export const KLIPY_REGEX = /^https?:\/\/static\.klipy\.com\/[^\s]+$/;

export function messageFiles(m: SourceMessage, media: boolean): SharedFile[] {
  const files: SharedFile[] = [];
  const content = m.content?.trim() ?? "";
  if (media && KLIPY_REGEX.test(content)) {
    files.push({ name: "GIF", mime: "image/gif",
      attachment: { id: m.id, filename: "GIF", file_url: content, file_size: null, mime_type: "image/gif" } });
  }
  m.attachments?.forEach((attachment, index) => {
    const fileMeta = m.encryption_version === 1 ? m.e2ee_file_keys?.[index] : undefined;
    if (m.encryption_version && !fileMeta) return;
    const name = fileMeta?.filename ?? attachment.filename;
    const mime = fileMeta?.mimeType ?? resolveMime(attachment);
    if (/^(image|video)\//.test(mime) === media) files.push({ attachment, fileMeta, name, mime });
  });
  return files;
}

export function sharedGroups(messages: SourceMessage[], confirmed: Set<string>, blocked: string[], tab: SharedTab) {
  const groups = new Map<number, Item[]>();
  const hidden = new Set(blocked);
  // Newest day first. Keep the sender's order within each multi-attachment message.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!confirmed.has(m.id) || m.author?.deleted_at || hidden.has(m.user_id) || m.message_type === "call") continue;
    const date = new Date(m.created_at);
    const day = date.setHours(0, 0, 0, 0);
    if (!Number.isFinite(day)) continue;
    const items = groups.get(day) ?? [];
    const source = { messageId: m.id, author: m.author?.display_name ?? m.author?.username ?? "" };
    const content = m.content?.trim() ?? "";
    if (tab === "sharedLinks") {
      if (KLIPY_REGEX.test(content)) continue;
      const urls = content.match(/https?:\/\/[^\s<]+/gi) ?? [];
      urls.forEach((url, index) => {
        try {
          // No preview fetches, credentials or signed query strings in the index.
          items.push({ ...source, id: m.id + ":" + index, host: new URL(url).hostname });
        } catch {
          // Incomplete URLs are ordinary chat text.
        }
      });
    } else {
      for (const file of messageFiles(m, tab === "sharedMedia")) {
        items.push({ ...source, id: file.attachment.id, file });
      }
    }
    if (items.length) groups.set(day, items);
  }
  return groups;
}
