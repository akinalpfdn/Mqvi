import { apiClient } from "./client";

export type GroupProfile = { username: string; display_name: string | null; avatar_url: string | null; deleted_at?: string };
export type GroupDMEntry = { id: string; name: string } & (
  | { membership_id: string; revision: number; created_at?: string; muted?: boolean; unread?: number;
      last_message?: { author_name?: string; seq: number; user_id: string; kind: string; content: string; created_at: string } }
  | { invitation_id: string; invited_by: string }
);

export type GroupDM = {
  id: string;
  name: string;
  description: string;
  avatar_url: string | null;
  owner_id: string;
  revision: number;
  created_at: string;
  members: (GroupProfile & { id: string; user_id: string; is_admin: boolean; joined_at: string })[];
};

export type JoinedGroup = Extract<GroupDMEntry, { membership_id: string }>;
export type GroupInvite = Exclude<GroupDMEntry, JoinedGroup>;

type IndexPage = { items: GroupDMEntry[]; next?: string };
type Version = { membership_id: string; revision: number };

export function listGroupDMs(after: string, signal: AbortSignal) {
  const cursor = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiClient<IndexPage>(`/group-dms${cursor}`, { signal });
}

const path = (id: string) => `/group-dms/${encodeURIComponent(id)}`;

export function getGroupDM(id: string, signal?: AbortSignal) {
  return apiClient<GroupDM>(path(id), { signal });
}

export function createGroupDM(name: string, friends: string[], nonce: string) {
  return apiClient<GroupDM>("/group-dms", {
    method: "POST", body: { name, friend_ids: friends, client_nonce: nonce },
  });
}

// Only send the two concurrency fields. A list entry can also carry group metadata.
function version({ membership_id, revision }: Version) {
  return { membership_id, revision };
}

export function updateGroupDM(id: string, v: Version, name: string, description: string) {
  return apiClient(path(id), { method: "PUT", body: { ...version(v), name, description } });
}

export function addGroupFriends(id: string, v: Version, friends: string[]) {
  return apiClient<{ invited_ids: string[] }>(`${path(id)}/members`, {
    method: "POST", body: { ...version(v), friend_ids: friends },
  });
}

export function setGroupAdmin(id: string, v: Version, user: string, admin: boolean) {
  return apiClient(`${path(id)}/members/${encodeURIComponent(user)}`, {
    method: "PATCH", body: { ...version(v), is_admin: admin },
  });
}

export function removeGroupMember(id: string, v: Version, user: string) {
  return apiClient(`${path(id)}/members/${encodeURIComponent(user)}`, { method: "DELETE", body: version(v) });
}

export function transferGroupDM(id: string, v: Version, user: string) {
  return apiClient(`${path(id)}/owner/${encodeURIComponent(user)}`, { method: "PUT", body: version(v) });
}

export function leaveGroupDM(id: string, v: Version) {
  return apiClient(`${path(id)}/leave`, { method: "POST", body: version(v) });
}

export function answerGroupInvitation(invitation: string, accept: boolean) {
  return apiClient(`/group-dm-invitations/${encodeURIComponent(invitation)}/respond`, {
    method: "POST", body: { accept },
  });
}
