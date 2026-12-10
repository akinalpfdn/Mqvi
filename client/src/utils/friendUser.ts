import type { FriendshipWithUser, User } from "../types";

/**
 * The profile card takes a User; a friend row knows the friend through the friendship record. That
 * record's date is when the friendship started, not when the user joined, so none is given and the
 * card leaves the join date out.
 */
export function friendToUser(friend: FriendshipWithUser): User {
  return {
    id: friend.user_id,
    username: friend.username,
    display_name: friend.display_name ?? null,
    avatar_url: friend.avatar_url ?? null,
    status: friend.user_status ?? "offline",
    custom_status: friend.user_custom_status ?? null,
    email: null,
    language: "en",
    is_platform_admin: false,
    has_seen_download_prompt: false,
    has_seen_welcome: false,
    dm_privacy: "message_request",
    created_at: "",
  };
}
