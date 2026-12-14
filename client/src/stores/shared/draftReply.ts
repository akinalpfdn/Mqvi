import type { ChatMessage } from "../../hooks/useChatContext";
import { useAuthStore } from "../authStore";
import { draftKey, useMobileStore } from "../mobileStore";

// Inactive conversations still own drafts. Change only the quoted message,
// preserving text, mention selections and the identity of an outstanding send.
export function updateDraftReply(mode: "channel" | "dm" | "voice", channel: string, id: string,
  edit: Pick<ChatMessage, "content" | "edited_at" | "author"> | null) {
  const owner = useAuthStore.getState().user?.id;
  if (!owner) return;
  const key = draftKey(owner, mode, channel);
  const mobile = useMobileStore.getState();
  const reply = mobile.drafts[key]?.reply;
  if (reply?.id !== id) return;
  mobile.updateDraft(key, (draft) => ({ ...draft, reply: edit ? { ...reply, ...edit } : null }));
}
