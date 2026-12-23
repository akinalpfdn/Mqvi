import { useMemo } from "react";
import { useAuthStore } from "../stores/authStore";
import type { ChatMessage } from "./useChatContext";

const EMPTY: ChatMessage[] = [];

/**
 * What a chat shows: its history or, until that could be read, the messages this user sent
 * meanwhile. Somebody else's live message alone would look like the whole conversation.
 */
export function useShownMessages(history: ChatMessage[] | undefined, arrived: ChatMessage[] | undefined): ChatMessage[] {
  const me = useAuthStore((s) => s.user?.id);
  return useMemo(() => history ?? arrived?.filter((m) => m.user_id === me) ?? EMPTY, [history, arrived, me]);
}
