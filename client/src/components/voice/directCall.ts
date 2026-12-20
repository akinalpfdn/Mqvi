import { createContext } from "react";
import type { P2PCall } from "../../types";

/** Only the DM tab provides this. Channel tabs can remain mounted next to it. */
export const DirectCallContext = createContext<(P2PCall & { layout?: "one-to-one" }) | null>(null);

export function callIdentity(call: P2PCall, userId: string) {
  if (call.group) return call.group.participants.find((member) => member.user_id === userId) ?? null;
  if (userId === call.caller_id) {
    return { user_id: userId, username: call.caller_username, display_name: call.caller_display_name, avatar_url: call.caller_avatar };
  }
  if (userId === call.receiver_id) {
    return { user_id: userId, username: call.receiver_username, display_name: call.receiver_display_name, avatar_url: call.receiver_avatar };
  }
  return null;
}
