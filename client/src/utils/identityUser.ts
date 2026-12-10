import type { User } from "../types";

/**
 * The profile card takes a User; many surfaces know a user only by id, names and avatar (a voice
 * participant, a DM call peer, a join request, an admin list row). The card looks them up in the
 * open server's members for roles and the join date; without that it leaves the date out, so none
 * is made up here.
 */
type Identity = {
  user_id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
};

export function identityToUser(state: Identity): User {
  return {
    id: state.user_id,
    username: state.username,
    display_name: state.display_name || null,
    avatar_url: state.avatar_url || null,
    status: "online",
    custom_status: null,
    email: null,
    language: "en",
    is_platform_admin: false,
    has_seen_download_prompt: false,
    has_seen_welcome: false,
    dm_privacy: "message_request",
    created_at: "",
  };
}
