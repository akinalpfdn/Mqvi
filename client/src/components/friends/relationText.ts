import type { FriendRelation } from "../../types";

/** What a row says at its end: the action where there is one, else what the two already are. */
export const RELATION_TEXT: Record<FriendRelation, string> = {
  none: "friendAdd",
  incoming: "friendAccept",
  outgoing: "friendStateRequested",
  friend: "friendState",
};

export function isOpen(relation: FriendRelation): boolean {
  return relation === "none" || relation === "incoming";
}
