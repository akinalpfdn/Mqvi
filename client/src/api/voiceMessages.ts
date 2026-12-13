/**
 * Voice channel ephemeral chat API.
 *
 * - GET    /api/voice-channels/{channelId}/messages
 * - POST   /api/voice-channels/{channelId}/messages   (JSON or multipart for files)
 * - PATCH  /api/voice-channels/{channelId}/messages/{messageId}
 * - DELETE /api/voice-channels/{channelId}/messages/{messageId}
 *
 * Server-side membership check: caller must currently be in the target voice channel.
 */

import { apiClient, uploadRequest, type UploadOptions } from "./client";
import type { ReactionGroup, VoiceMessage } from "../types";

type SessionPage = { messages: VoiceMessage[]; before: string; can_manage_messages: boolean };

export function listVoiceMessages(channelId: string, before = "") {
  // Old servers ignore view=session and return an array without reply/reaction support.
  const query = new URLSearchParams({ view: "session" });
  if (before) query.set("before", before);
  return apiClient<SessionPage | VoiceMessage[]>(`/voice-channels/${channelId}/messages?${query}`);
}

export function setVoiceReaction(channelId: string, messageId: string, emoji: string, active: boolean) {
  return apiClient<ReactionGroup[]>(`/voice-channels/${channelId}/messages/${messageId}/reactions`, {
    method: "PUT", body: { emoji, active },
  });
}

export async function sendVoiceMessage(
  channelId: string,
  content: string,
  files?: File[],
  upload?: UploadOptions,
  replyToId?: string
) {
  if (files && files.length > 0) {
    const formData = new FormData();
    formData.append("content", content);
    if (replyToId) formData.append("reply_to_id", replyToId);
    for (const file of files) {
      formData.append("files", file);
    }
    return uploadRequest<VoiceMessage>(`/voice-channels/${channelId}/messages`, formData, upload);
  }
  return apiClient<VoiceMessage>(`/voice-channels/${channelId}/messages`, {
    method: "POST",
    body: { content, reply_to_id: replyToId },
  });
}

export async function editVoiceMessage(channelId: string, messageId: string, content: string) {
  return apiClient<VoiceMessage>(`/voice-channels/${channelId}/messages/${messageId}`, {
    method: "PATCH",
    body: { content },
  });
}

export async function deleteVoiceMessage(channelId: string, messageId: string) {
  return apiClient<void>(`/voice-channels/${channelId}/messages/${messageId}`, {
    method: "DELETE",
  });
}
