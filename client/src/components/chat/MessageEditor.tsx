import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToastStore } from "../../stores/toastStore";
import { convertMentionTokens } from "../../utils/mentionTokens";
import type { ChatMessage } from "../../hooks/useChatContext";
import type { MessageActions } from "./Message";
import EmojiPicker from "../shared/EmojiPicker";
import MentionAutocomplete, { type MentionSelection } from "./MentionAutocomplete";

/** Size an edit textarea to its content so the whole message is visible while editing. */
function autoGrowEdit(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

type Props = {
  message: ChatMessage;
  actions: MessageActions;
  isTouch: boolean;
  onClose: () => void;
};

export default function MessageEditor({ message, actions, isTouch, onClose }: Props) {
  const { t } = useTranslation("chat");
  const { serverId, mode, members, editMessage } = actions;
  const [saving, setSaving] = useState(false);
  const [editContent, setEditContent] = useState(message.content ?? "");
  const [editMentionQuery, setEditMentionQuery] = useState<string | null>(null);
  const editMentionStartRef = useRef<number>(-1);
  const editMentionSelectionsRef = useRef<MentionSelection[]>([]);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  // Callback ref: size the textarea to its content as soon as edit mode opens.
  const setEditTextareaRef = useCallback((el: HTMLTextAreaElement | null) => {
    editTextareaRef.current = el;
    if (el) autoGrowEdit(el);
  }, []);
  const [editEmojiOpen, setEditEmojiOpen] = useState(false);

  /** Save edit on Enter */
  async function handleEditSave() {
    const tokenized = convertMentionTokens(editContent.trim(), editMentionSelectionsRef.current);
    if (tokenized && tokenized !== message.content) {
      if (saving) return;
      setSaving(true);
      try {
        if (!await editMessage(message.id, tokenized).catch(() => false)) {
          useToastStore.getState().addToast("error", t("editMessageFailed"));
          return;
        }
      } finally {
        setSaving(false);
      }
    }
    editMentionSelectionsRef.current = [];
    onClose();
  }

  /** Cancel edit on Escape */
  function handleEditCancel() {
    setEditContent(message.content ?? "");
    setEditMentionQuery(null);
    onClose();
  }

  /** Detect @mention while editing */
  function handleEditChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    setEditContent(value);
    autoGrowEdit(e.target);

    const cursorPos = e.target.selectionStart ?? value.length;
    const textBeforeCursor = value.slice(0, cursorPos);
    const atIndex = textBeforeCursor.lastIndexOf("@");

    if (atIndex >= 0) {
      const charBeforeAt = atIndex > 0 ? textBeforeCursor[atIndex - 1] : " ";
      if (charBeforeAt === " " || charBeforeAt === "\n" || atIndex === 0) {
        const query = textBeforeCursor.slice(atIndex + 1);
        if (!query.includes("\n")) {
          editMentionStartRef.current = atIndex;
          setEditMentionQuery(query);
        } else {
          setEditMentionQuery(null);
        }
      } else {
        setEditMentionQuery(null);
      }
    } else {
      setEditMentionQuery(null);
    }
  }

  /** Insert selected mention into edit content */
  function handleEditMentionSelect(mention: MentionSelection) {
    const start = editMentionStartRef.current;
    if (start < 0) return;

    editMentionSelectionsRef.current.push(mention);

    const cursorPos = editTextareaRef.current?.selectionStart ?? editContent.length;
    const before = editContent.slice(0, start);
    const after = editContent.slice(cursorPos);
    const displayText = `@${mention.name}`;
    const newContent = `${before}${displayText} ${after}`;

    setEditContent(newContent);
    setEditMentionQuery(null);
    editMentionStartRef.current = -1;

    requestAnimationFrame(() => {
      if (editTextareaRef.current) {
        const pos = start + displayText.length + 1;
        editTextareaRef.current.selectionStart = pos;
        editTextareaRef.current.selectionEnd = pos;
        editTextareaRef.current.focus();
      }
    });
  }

  /** Insert an emoji at the cursor while editing */
  function handleEditEmojiSelect(emoji: string) {
    const cursorPos = editTextareaRef.current?.selectionStart ?? editContent.length;
    setEditContent(editContent.slice(0, cursorPos) + emoji + editContent.slice(cursorPos));
    setEditEmojiOpen(false);
    requestAnimationFrame(() => {
      const el = editTextareaRef.current;
      if (!el) return;
      const pos = cursorPos + emoji.length;
      el.selectionStart = pos;
      el.selectionEnd = pos;
      el.focus();
      autoGrowEdit(el);
    });
  }

  return (
    <div className="msg-edit-area">
      {editMentionQuery !== null && mode !== "dm" && (
        <MentionAutocomplete
          query={editMentionQuery}
          serverId={serverId}
          participants={mode === "voice" || mode === "group" ? members : undefined}
          onSelect={handleEditMentionSelect}
          onClose={() => { setEditMentionQuery(null); editMentionStartRef.current = -1; }}
        />
      )}
      <textarea
        ref={setEditTextareaRef}
        readOnly={saving}
        value={editContent}
        onChange={handleEditChange}
        onKeyDown={(e) => {
          if (editMentionQuery !== null) {
            if (["Enter", "Tab", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) return;
          }
          // Touch has no Shift+Enter and no Escape — the footer buttons take over.
          if (e.key === "Enter" && !e.shiftKey && !isTouch) {
            e.preventDefault();
            handleEditSave();
          }
          if (e.key === "Escape") handleEditCancel();
        }}
        className="msg-edit-textarea"
        rows={1}
        autoFocus
      />
      <div className="msg-edit-footer">
        <div className="msg-edit-emoji-wrap">
          <button
            type="button"
            className="msg-edit-emoji-btn"
            onClick={() => setEditEmojiOpen((v) => !v)}
            title={t("emoji")}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="M8 14s1.5 2 4 2 4-2 4-2" />
              <line x1="9" y1="9" x2="9.01" y2="9" />
              <line x1="15" y1="9" x2="15.01" y2="9" />
            </svg>
          </button>
          {editEmojiOpen && (
            <EmojiPicker
              onSelect={handleEditEmojiSelect}
              onClose={() => setEditEmojiOpen(false)}
              column
            />
          )}
        </div>
        {isTouch ? (
          <div className="msg-edit-actions">
            <button type="button" className="msg-edit-cancel-btn" onClick={handleEditCancel}>
              {t("editCancelButton")}
            </button>
            <button type="button" className="msg-edit-save-btn" onClick={handleEditSave}>
              {t("editSaveButton")}
            </button>
          </div>
        ) : (
          <p className="msg-edit-hint">
            escape = {t("editCancel", "cancel")}, enter = {t("editSave", "save")}
          </p>
        )}
      </div>
    </div>
  );
}
