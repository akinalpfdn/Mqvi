import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { MemberWithRoles } from "../../types";
import { MAX_MESSAGE_LENGTH } from "../../utils/constants";
import { isUndo, type MentionText, type TextEdit } from "../../utils/mentions";
import MentionAutocomplete from "../chat/MentionAutocomplete";
import { useMentionTyping } from "../chat/useMentionTyping";

/** The message's own text, written on from here. */
export type Caption = {
  text: string;
  read: () => MentionText;
  edit: (change: TextEdit) => MentionText;
  write: (next: MentionText) => void;
  /** Absent in a 1:1 conversation, which has nobody to mention. */
  mentions?: { serverId?: string; participants?: MemberWithRoles[] };
};

export default function CaptionField({ caption, onAdd }: { caption: Caption; /** Absent when the message takes no more. */ onAdd?: () => void }) {
  const { t } = useTranslation("chat");
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, read, edit, write, mentions } = caption;
  const mention = useMentionTyping(field, read, write);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  return (
    <div className="photo-caption">
      {mentions && mention.query !== null && (
        <MentionAutocomplete query={mention.query} {...mentions} onSelect={mention.select} onClose={mention.close} />
      )}
      {onAdd && (
        <button type="button" aria-label={t("photoAdd")} title={t("photoAdd")} onClick={onAdd}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M18 2v7M14.5 5.5h7M4 17l4.5-4.5 3 3L15 12l5 5" /></svg>
        </button>
      )}
      <textarea ref={field} rows={1} maxLength={MAX_MESSAGE_LENGTH} value={text} placeholder={t("photoCaption")} aria-label={t("photoCaption")}
        onChange={(e) => {
          const cursor = e.target.selectionStart ?? e.target.value.length;
          mention.typed(edit({ text: e.target.value, cursor, undone: isUndo(e.nativeEvent) }), cursor);
        }} />
    </div>
  );
}
