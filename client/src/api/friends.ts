/**
 * Friends API — friendship system endpoints.
 */

import { apiClient } from "./client";
import type { FoundPerson, FriendshipWithUser, FriendRequestsResponse, FriendSuggestion } from "../types";

export function listFriends() {
  return apiClient<FriendshipWithUser[]>("/friends");
}

export function listRequests() {
  return apiClient<FriendRequestsResponse>("/friends/requests");
}

export function sendRequest(username: string) {
  return apiClient<FriendshipWithUser>("/friends/requests", {
    method: "POST",
    body: { username },
  });
}

export function acceptRequest(requestId: string) {
  return apiClient<FriendshipWithUser>(`/friends/requests/${requestId}/accept`, {
    method: "POST",
  });
}

export function declineRequest(requestId: string) {
  return apiClient<{ message: string }>(`/friends/requests/${requestId}`, {
    method: "DELETE",
  });
}

/** People whose username or display name begins with what was typed. */
export function searchPeople(typed: string, signal: AbortSignal) {
  return apiClient<FoundPerson[]>(`/friends/search?q=${encodeURIComponent(typed)}`, { signal });
}

export function listSuggestions() {
  return apiClient<FriendSuggestion[]>("/friends/suggestions");
}

/** The person is not suggested to this user again. */
export function dismissSuggestion(userId: string) {
  return apiClient<{ message: string }>(`/friends/suggestions/${userId}`, { method: "DELETE" });
}

export function removeFriend(userId: string) {
  return apiClient<{ message: string }>(`/friends/${userId}`, {
    method: "DELETE",
  });
}
