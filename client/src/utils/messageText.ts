/** A message as plain text, where it is read outside its own bubble: previews, quotes, pins, search. */
import { mentionsToText, type MentionMember, type MentionRole } from "./mentions";

/** A message that is only a GIF is its address; the chat shows the picture in its place. */
export function isGifLink(text: string | null | undefined): boolean {
  return /^https?:\/\/static\.klipy\.com\/\S+$/.test(text?.trim() ?? "");
}

export function plainText(text: string, members: readonly MentionMember[], roles: readonly MentionRole[]): string {
  return isGifLink(text) ? "GIF" : mentionsToText(text, members, roles);
}
