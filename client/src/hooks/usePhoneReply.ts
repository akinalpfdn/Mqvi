import { useCallback } from "react";
import type { ChatMessage } from "./useChatContext";
import { useAuthStore } from "../stores/authStore";
import { draftKey, useMobileStore } from "../stores/mobileStore";
import { useUIStore } from "../stores/uiStore";

/** Desktop uses its existing store. Phone replies follow the draft, even after leaving the page. */
export function usePhoneReply(mode: "channel" | "dm" | "group" | "voice", id: string) {
  const owner = useAuthStore((s) => s.user?.id);
  const phone = useUIStore((s) => s.singleConversation || mode === "group");
  const key = phone && owner ? draftKey(owner, mode, id) : null;
  const reply = useMobileStore((s) => key ? s.drafts[key]?.reply ?? null : null);
  const select = useCallback((message: ChatMessage | null) => {
    if (!key || useAuthStore.getState().user?.id !== owner) return;
    useMobileStore.getState().updateDraft(key, (draft) => ({ ...draft, reply: message }));
  }, [key, owner]);
  return phone ? { reply, select } : null;
}
