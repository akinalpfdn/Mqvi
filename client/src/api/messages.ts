/**
 * Message API — server-scoped message CRUD.
 *
 * - GET    /api/servers/{serverId}/channels/{id}/messages  — cursor-based pagination
 * - GET    /api/servers/{serverId}/channels/{id}/changes   — what changed after a position
 * - POST   /api/servers/{serverId}/channels/{id}/messages  — send message (JSON or multipart)
 * - PATCH  /api/servers/{serverId}/messages/{id}           — edit message
 * - DELETE /api/servers/{serverId}/messages/{id}           — delete message
 */

import { apiClient, uploadRequest, appendThumbnails, type UploadOptions } from "./client";
import type { GeneratedThumbnail } from "../utils/imageEncoding";
import type { ChangesOf, Message, MessagePage } from "../types";
import { boundedRead } from "./boundedRead";

export async function getMessages(
  serverId: string,
  channelId: string,
  before?: string,
  limit?: number,
  superseded?: AbortSignal
) {
  const params = new URLSearchParams();
  if (before) params.set("before", before);
  if (limit) params.set("limit", limit.toString());

  const query = params.toString();
  const endpoint = `/servers/${serverId}/channels/${channelId}/messages${query ? `?${query}` : ""}`;

  return boundedRead<MessagePage>(endpoint, superseded);
}

/** What changed in a channel after a position, new messages included. */
export function getChanges(serverId: string, channelId: string, after: number, superseded?: AbortSignal) {
  return boundedRead<ChangesOf<Message>>(
    `/servers/${serverId}/channels/${channelId}/changes?after=${after}&creates=1`, superseded,
  );
}

/**
 * Sends a new message. Uses multipart/form-data when files are attached,
 * JSON otherwise. Browser sets Content-Type automatically for FormData.
 */
export async function sendMessage(
  serverId: string,
  channelId: string,
  content: string,
  files?: File[],
  replyToId?: string,
  upload?: UploadOptions,
  thumbs?: (GeneratedThumbnail | null)[],
  clientNonce?: string,
  stickerId?: string
) {
  if (files && files.length > 0) {
    const formData = new FormData();
    formData.append("content", content);
    if (replyToId) {
      formData.append("reply_to_id", replyToId);
    }
    if (clientNonce) {
      formData.append("client_nonce", clientNonce);
    }
    for (const file of files) {
      formData.append("files", file);
    }

    appendThumbnails(formData, thumbs);

    return uploadRequest<Message>(
      `/servers/${serverId}/channels/${channelId}/messages`,
      formData,
      upload
    );
  }

  return apiClient<Message>(`/servers/${serverId}/channels/${channelId}/messages`, {
    method: "POST",
    body: { content, reply_to_id: replyToId, client_nonce: clientNonce, sticker_id: stickerId },
    signal: upload?.signal,
    canRetry: upload?.canRetry,
  });
}

/**
 * Sends an E2EE channel message. Ciphertext is a JSON-serialized SenderKeyMessage.
 * Uses multipart when encrypted files are attached.
 */
export async function sendEncryptedMessage(
  serverId: string,
  channelId: string,
  ciphertext: string,
  senderDeviceId: string,
  metadata: string,
  files?: File[],
  replyToId?: string,
  upload?: UploadOptions,
  thumbs?: (GeneratedThumbnail | null)[],
  clientNonce?: string
) {
  if (files && files.length > 0) {
    const formData = new FormData();
    formData.append("encryption_version", "1");
    formData.append("ciphertext", ciphertext);
    formData.append("sender_device_id", senderDeviceId);
    formData.append("e2ee_metadata", metadata);
    if (replyToId) {
      formData.append("reply_to_id", replyToId);
    }
    if (clientNonce) {
      formData.append("client_nonce", clientNonce);
    }
    for (const file of files) {
      formData.append("files", file);
    }

    appendThumbnails(formData, thumbs);

    return uploadRequest<Message>(
      `/servers/${serverId}/channels/${channelId}/messages`,
      formData,
      upload
    );
  }

  return apiClient<Message>(`/servers/${serverId}/channels/${channelId}/messages`, {
    method: "POST",
    body: {
      encryption_version: 1,
      ciphertext,
      sender_device_id: senderDeviceId,
      e2ee_metadata: metadata,
      ...(replyToId ? { reply_to_id: replyToId } : {}),
      ...(clientNonce ? { client_nonce: clientNonce } : {}),
    },
    signal: upload?.signal,
    canRetry: upload?.canRetry,
  });
}

/** Edits an E2EE channel message. */
export function editEncryptedMessage(
  serverId: string,
  messageId: string,
  ciphertext: string,
  senderDeviceId: string,
  metadata: string
) {
  return apiClient<Message>(`/servers/${serverId}/messages/${messageId}`, {
    method: "PATCH",
    body: {
      encryption_version: 1,
      ciphertext,
      sender_device_id: senderDeviceId,
      e2ee_metadata: metadata,
    },
  });
}

/** Edits a message (owner only). */
export async function editMessage(serverId: string, messageId: string, content: string) {
  return apiClient<Message>(`/servers/${serverId}/messages/${messageId}`, {
    method: "PATCH",
    body: { content },
  });
}

/** Deletes a message (owner or MANAGE_MESSAGES permission). */
export async function deleteMessage(serverId: string, messageId: string) {
  return apiClient<{ message: string }>(`/servers/${serverId}/messages/${messageId}`, {
    method: "DELETE",
  });
}