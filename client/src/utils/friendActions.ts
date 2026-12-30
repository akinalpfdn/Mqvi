// Friend actions for places that have no room of their own for an answer: whatever does not work is said in a toast.

import i18n from "../i18n";
import { useAuthStore } from "../stores/authStore";
import { useFriendStore } from "../stores/friendStore";
import { useToastStore } from "../stores/toastStore";

/** Server refusal codes and how to word them; anything else gets a gentle "try again". */
const REFUSALS: Record<string, string> = {
  friend_user_not_found: "friendErrorNotFound",
  friend_self: "friendErrorSelf",
  friend_already_friends: "friendErrorAlreadyFriends",
  friend_request_pending: "friendErrorPending",
  friend_invalid_username: "friendErrorInvalid",
};

/** The text key for a request that was not sent. Never the server's raw text. */
export function refusalKey(code: string | undefined): string {
  return (code && REFUSALS[code]) || "friendErrorGeneric";
}

async function sayIfFailed(action: Promise<string | null>): Promise<boolean> {
  const owner = useAuthStore.getState().user?.id;
  const failure = await action.catch(() => i18n.t("friendActionFailed"));
  // The next account has nothing to do with it.
  if (failure !== null && owner === useAuthStore.getState().user?.id) useToastStore.getState().addToast("error", failure);
  return failure === null;
}

const unless = async (done: Promise<boolean>) => (await done) ? null : i18n.t("friendActionFailed");

export function askFriend(username: string): Promise<boolean> {
  return sayIfFailed(useFriendStore.getState().sendRequest(username)
    .then((res) => res.success ? null : i18n.t(refusalKey(res.code), { username })));
}

export function acceptFriend(requestId: string): Promise<boolean> {
  return sayIfFailed(unless(useFriendStore.getState().acceptRequest(requestId)));
}

/** Declines somebody's request, or takes the user's own back. */
export function declineFriend(requestId: string): Promise<boolean> {
  return sayIfFailed(unless(useFriendStore.getState().declineRequest(requestId)));
}

export function endFriendship(userId: string): Promise<boolean> {
  return sayIfFailed(unless(useFriendStore.getState().removeFriend(userId)));
}
