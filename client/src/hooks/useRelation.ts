import { useShallow } from "zustand/react/shallow";
import { relationTo, useFriendStore } from "../stores/friendStore";

/** What people are to the user now, following requests answered on this device or another. */
export function useRelation() {
  const state = useFriendStore(useShallow((s) => ({
    friends: s.friends, incoming: s.incoming, outgoing: s.outgoing,
    friendsFailed: s.friendsFailed, requestsFailed: s.requestsFailed,
  })));
  return (person: Parameters<typeof relationTo>[1]) => relationTo(state, person);
}
