import { useCallback, useRef, useState, type RefObject } from "react";
import { mentionBeingTyped, pickMention, type MentionSelection, type MentionText } from "../../utils/mentions";

/** The @name being typed in a message field: what to look for, and putting the picked one in. */
export function useMentionTyping(field: RefObject<HTMLTextAreaElement | null>, read: () => MentionText, write: (next: MentionText) => void) {
  const [query, setQuery] = useState<string | null>(null);
  const start = useRef(-1);

  function typed(edited: MentionText | null, cursor: number) {
    const typing = edited && mentionBeingTyped(edited, cursor);
    if (typing) start.current = typing.start;
    setQuery(typing ? typing.query : null);
  }

  const close = useCallback(() => {
    setQuery(null);
    start.current = -1;
  }, []);

  function select(mention: MentionSelection) {
    if (start.current < 0) return;
    const written = read();
    const picked = pickMention(written, start.current, field.current?.selectionStart ?? written.text.length, mention);
    write(picked.written);
    close();
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(picked.cursor, picked.cursor);
    });
  }

  return { query, typed, select, close };
}
