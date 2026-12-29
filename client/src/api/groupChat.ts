import { SERVER_URL } from "../utils/constants";
import { apiClient, ensureFreshFileToken, getFileToken, uploadRequest, type UploadOptions } from "./client";

import type { GroupProfile } from "./groupDM";
import type { MessageSticker } from "../types";

export type GroupMessage = {
  author: GroupProfile;
  id: string;
  group_id: string;
  seq: number;
  user_id: string;
  kind: "message" | "joined" | "left" | "removed";
  content: string;
  /** The message is this sticker, and its content only stand-in text. */
  sticker?: MessageSticker;
  pinned: boolean;
  created_at: string;
  edited_at?: string;
  reply?: { author: GroupProfile; id: string; user_id: string; content: string; sticker?: boolean; deleted: boolean };
  attachments: { filename: string; file_url: string; file_size: number; mime_type: string }[];
  reactions: { user_id: string; emoji: string }[];
};

export type GroupHistory = {
  membership_id: string;
  messages: GroupMessage[];
  receipts: { user_id: string; start_seq: number; read_seq: number; delivered_seq: number }[];
  more: boolean;
};

type Page = { before?: number; after?: number; q?: string; pinned?: boolean };
export type GroupTarget = { id: string; membership_id: string };
const base = (id: string) => "/group-dms/" + encodeURIComponent(id);
const path = (id: string) => base(id) + "/messages";

export function groupHistory(id: string, filter: Page = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (filter.before) params.set("before", String(filter.before));
  if (filter.after) params.set("after", String(filter.after));
  if (filter.q) params.set("q", filter.q);
  if (filter.pinned) params.set("pinned", "1");
  return apiClient<GroupHistory>(path(id) + (params.size ? "?" + params : ""), { signal });
}

export function sendGroupMessage(
  group: GroupTarget, nonce: string, content: string, replyTo?: string,
  files: File[] = [], options?: UploadOptions, stickerId?: string,
) {
  const body = {
    membership_id: group.membership_id, client_nonce: nonce, content, reply_to: replyTo ?? "",
    // Older servers refuse a field they do not know.
    ...(stickerId ? { sticker_id: stickerId } : {}),
  };
  if (!files.length) {
    return apiClient<GroupMessage>(path(group.id), { method: "POST", body, signal: options?.signal, canRetry: options?.canRetry });
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) form.append(key, value);
  for (const file of files) form.append("files", file);
  return uploadRequest<GroupMessage>(path(group.id), form, options);
}

export type GroupAction =
  | { kind: "edit"; content: string }
  | { kind: "delete" }
  | { kind: "pin"; enabled: boolean }
  | { kind: "reaction"; emoji: string; enabled: boolean }
  | { kind: "receipt"; read: boolean };

export function updateGroupMessage(group: GroupTarget, messageId: string, action: GroupAction) {
  const url = path(group.id) + "/" + encodeURIComponent(messageId);
  const body = { membership_id: group.membership_id };
  switch (action.kind) {
    case "edit": return apiClient(url, { method: "PATCH", body: { ...body, content: action.content } });
    case "delete": return apiClient(url, { method: "DELETE", body });
    case "receipt": return apiClient(url + "/receipt", { method: "PUT", body: { ...body, enabled: action.read } });
    case "reaction": return apiClient(url + "/reaction", { method: "PUT", body: { ...body, emoji: action.emoji, enabled: action.enabled } });
    case "pin": return apiClient(url + "/pin", { method: "PUT", body: { ...body, enabled: action.enabled } });
  }
}

export function muteGroup(group: GroupTarget, enabled: boolean) {
  return apiClient(base(group.id) + "/mute", { method: "PUT", body: { membership_id: group.membership_id, enabled } });
}

// Group files always require a live membership. Web can use the file
// cookie and native clients can supply the file-scoped bearer.
export async function downloadGroupFile(path: string, signal: AbortSignal) {
  if (!/^\/api\/files\/group-dm\/[a-f0-9-]{36}\/[a-f0-9]{16}_[^/?#\\]+$/.test(path)) {
    throw new Error("Invalid group attachment path");
  }
  await ensureFreshFileToken();
  const token = getFileToken();
  const response = await fetch(SERVER_URL + path, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    credentials: token ? "omit" : "same-origin",
    signal, cache: "no-store", redirect: "error",
  });
  if (!response.ok) throw new Error("Group attachment unavailable");
  return response.blob();
}
