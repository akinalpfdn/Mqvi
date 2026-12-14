import type { MentionSelection } from "../components/chat/MentionAutocomplete";

export function convertMentionTokens(text: string, selections: readonly MentionSelection[]): string {
  let result = text;
  const sorted = [...selections].sort((a, b) => b.name.length - a.name.length);
  for (const m of sorted) {
    const token = m.type === "role" ? `<@&${m.id}>` : `<@${m.id}>`;
    const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(`@${escaped}`, "gi"), token);
  }
  return result;
}
