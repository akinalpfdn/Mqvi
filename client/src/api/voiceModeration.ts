/**
 * Voice moderation API — members' server mute and server deafen, kept until a moderator lifts them.
 */

import { apiClient } from "./client";
import type { VoiceModeration, VoiceModerationChange } from "../types";

/** Members of the server with a server mute or deafen, by user id. */
export async function listVoiceModeration(serverId: string) {
  return apiClient<Record<string, VoiceModeration>>(`/servers/${serverId}/voice-moderation`);
}

/** Applies or lifts a member's server mute / deafen; returns the flags as stored. */
export async function setVoiceModeration(serverId: string, userId: string, change: VoiceModerationChange) {
  return apiClient<VoiceModeration>(`/servers/${serverId}/members/${userId}/voice-moderation`, {
    method: "PUT",
    body: change,
  });
}
