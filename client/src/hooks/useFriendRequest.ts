import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFriendStore } from "../stores/friendStore";

/** Server refusal codes and how to word them; anything else gets a gentle "try again". */
const REFUSALS: Record<string, string> = {
  friend_user_not_found: "friendErrorNotFound",
  friend_self: "friendErrorSelf",
  friend_already_friends: "friendErrorAlreadyFriends",
  friend_request_pending: "friendErrorPending",
  friend_invalid_username: "friendErrorInvalid",
};

type Outcome = { success: boolean; code?: string };
export type FriendNotice = { tone: "success" | "info"; message: string };

/** Asking somebody to be a friend, from the field, a found row or a suggestion: one press each, refusals worded. */
export function useFriendRequest() {
  const { t } = useTranslation("common");
  const flights = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<FriendNotice | null>(null);

  /** Undefined when one about the same person is still on its way. */
  async function run(username: string, ask: () => Promise<Outcome>): Promise<Outcome | undefined> {
    if (flights.current.has(username)) return undefined;
    flights.current.add(username);
    setBusy(new Set(flights.current));
    setNotice(null);
    const res: Outcome = await ask().catch(() => ({ success: false }));
    flights.current.delete(username);
    setBusy(new Set(flights.current));
    if (!res.success) {
      // Never the server's raw text: a refusal is worded kindly, anything unknown as a retry.
      setNotice({ tone: "info", message: t((res.code && REFUSALS[res.code]) || "friendErrorGeneric", { username }) });
    }
    return res;
  }

  function send(username: string) {
    return run(username, () => useFriendStore.getState().sendRequest(username));
  }

  function accept(requestId: string, username: string) {
    return run(username, async () => ({ success: await useFriendStore.getState().acceptRequest(requestId) }));
  }

  return { busy, notice, setNotice, run, send, accept };
}
