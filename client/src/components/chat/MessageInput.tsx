/** MessageInput — Message compose area. Works in both channel and DM via ChatContext. */

import { useState, useRef, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo } from "react";
import { createPortal, flushSync } from "react-dom";
import { useComposerFiles } from "./useComposerFiles";
import { useComposerCommands } from "./useComposerCommands";
import { useTranslation } from "react-i18next";
import { useChatContext } from "../../hooks/useChatContext";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import type { Sticker } from "../../types";
import { forgetText, onReturned, placeFiles, placeText, useComposerSendStore, type ComposerSend, type Returned } from "../../stores/composerSendStore";
import { usePhotoSessionStore } from "../../stores/photoSessionStore";
import { draftKey, useMobileStore } from "../../stores/mobileStore";
import { useUIStore } from "../../stores/uiStore";
import { useAuthStore } from "../../stores/authStore";
import { useRolesForServer } from "../../stores/roleStore";
import { useIsTouch } from "../../hooks/useMediaQuery";
import {
  editMentions, isUndo, mentionsToTokens, NOTHING_WRITTEN, type MentionText, type TextEdit,
} from "../../utils/mentions";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_MESSAGE_LENGTH } from "../../utils/constants";
import {
  executeChatCommand,
  getCommandQuery,
  hasCommandSuggestion,
  isChatCommand,
} from "../../utils/chatCommands";
import EmojiPicker from "../shared/EmojiPicker";
import PhoneExpressionPicker from "./PhoneExpressionPicker";
import { useKeyboardPictures } from "./useKeyboardPictures";
import { useMentionTyping } from "./useMentionTyping";
import { usePhonePicker } from "./usePhonePicker";
import GifPicker from "../shared/GifPicker";
import StickerPicker from "../stickers/StickerPicker";
import StickersModal from "../stickers/StickersModal";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import UploadProgress from "../shared/UploadProgress";
import PhotoEditor, { type Unfinished } from "../photo/PhotoEditor";
import FilePreview from "./FilePreview";
import MentionAutocomplete from "./MentionAutocomplete";
import CommandAutocomplete from "./CommandAutocomplete";
import ReplyBar from "./ReplyBar";
import VoiceRecordButton, { MicrophoneIcon } from "./VoiceRecordButton";

type MessageInputProps = {
  openSearch: (query: string) => void;
};

const AUTO_MAX_HEIGHT = 200; // px — auto-grow cap while the input sizes itself to content
const MIN_INPUT_HEIGHT = 40; // px — one line + padding, floor for a manual resize
const MAX_INPUT_HEIGHT = 500; // px — absolute ceiling for a manual resize
const MAX_INPUT_RATIO = 0.5; // and never taller than half the viewport

// CSS field-sizing auto-grows the textarea natively, with none of the per-keystroke
// measure-then-write reflow. Where it isn't supported we fall back to the JS measure.
const SUPPORTS_FIELD_SIZING =
  typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content") === true;

function CameraIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

const NO_SENDS: ComposerSend[] = [];

function MessageInput(props: MessageInputProps) {
  const { mode, channelId } = useChatContext();
  const owner = useAuthStore((s) => s.user?.id);
  const phone = useUIStore((s) => s.singleConversation);
  const identity = draftKey(owner ?? "", mode, channelId ?? "");
  const draftId = (phone || mode === "group") && channelId && owner ? identity : null;
  return <Composer key={identity} {...props} identity={identity} draftId={draftId} />;
}

function Composer({ openSearch, identity, draftId }: MessageInputProps & { identity: string; draftId: string | null }) {
  const { t } = useTranslation("chat");
  const executeCommandAction = useComposerCommands(openSearch);
  const {
    mode,
    channelId,
    channelName,
    serverId,
    canSend,
    sendMessage,
    sendSticker,
    sendsInBackground,
    replyingTo,
    setReplyingTo,
    sendTyping,
    members,
    participants,
  } = useChatContext();
  const roles = useRolesForServer(serverId);
  const addToast = useToastStore((s) => s.addToast);
  const isTouch = useIsTouch();

  const phoneComposer = useUIStore((s) => s.singleConversation);
  const owner = useAuthStore((s) => s.user?.id);
  const draft = useMobileStore((s) => draftId ? s.drafts[draftId] : undefined);
  const [local, setLocal] = useState<MentionText>(NOTHING_WRITTEN);
  const localNow = useRef(local);
  function putLocal(next: MentionText) {
    localNow.current = next;
    setLocal(next);
  }
  const { text: content, mentions } = draftId ? draft ?? NOTHING_WRITTEN : local;
  // Kept out of the draft: the field's own undo goes no further back than this mount.
  const undoRef = useRef<MentionText>(undefined);
  function write(next: MentionText) {
    if (draftId && useAuthStore.getState().user?.id !== owner) return;
    undoRef.current = next.before;
    const { text, mentions } = next;
    if (!text) forgetText(identity);
    if (draftId) useMobileStore.getState().updateDraft(draftId, (d) => ({ ...d, text, mentions }));
    else putLocal({ text, mentions });
  }
  function edit(change: TextEdit) {
    const edited = editMentions(readWritten(), change, { members, roles });
    write(edited);
    return edited;
  }
  /** On their way or waiting, whoever sent them: this field can have been closed in between. */
  const sends = useComposerSendStore((s) => s.sends[identity]) ?? NO_SENDS;
  const uploadProgress = useComposerSendStore((s) => s.progress[identity]);
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => { isGone.current = true; };
  }, []);

  // Manual resize: null = auto-grow to content (default), a number = user-dragged fixed height.
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const resizeStartRef = useRef<{ startY: number; startHeight: number; max: number; moved: boolean } | null>(null);

  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showGifPicker, setShowGifPicker] = useState(false);
  const hasStickers = useStickerStore((s) => s.available) && !!sendSticker;
  const [showStickerPicker, setShowStickerPicker] = useState(false);
  /** What the stickers' window opens on; null while it is closed. */
  const [stickerPlace, setStickerPlace] = useState<string | null>(null);
  const closeStickers = useCallback(() => setStickerPlace(null), [setStickerPlace]);

  const [commandQuery, setCommandQuery] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const readWritten = () => ({ text: content, mentions, before: undoRef.current });
  const mention = useMentionTyping(textareaRef, readWritten, write);
  const { slot, sheet, snap, picker, closing, open: openPanel, close: closePanel, back: closePanelBack, returnToKeyboard, toggleSearch } =
    usePhonePicker(textareaRef, phoneComposer && canSend ? channelId : null);
  const panel = picker?.panel;
  const expressionsOpen = panel === "emoji" || panel === "gif" || panel === "sticker";
  const showKeyboard = expressionsOpen && !closing && picker?.mode !== "return";
  const attachmentsOpen = panel === "attachments" && !closing && picker?.mode !== "return";
  const pickerProps = picker && {
    "data-panel": panel,
    "data-enter": picker.animate || undefined,
    "data-mode": picker.mode,
    style: picker.height ? { "--picker-height": `${picker.height}px` } as React.CSSProperties : undefined,
  };
  // Three inputs rather than one whose accept is rewritten before each click: accept is what
  // decides which picker the OS opens, and mutating it imperatively races the click on Android.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [showAttachSheet, setShowAttachSheet] = useState(false);

  const { files, besidePhotos, fit, handOver, rearrange, acceptFiles, pickFrom, photoEditor, handlePaste, handleFileSelect, handlePictureSelect, handleFileRemove } =
    useComposerFiles(identity, () => { closePanel(); setShowAttachSheet(false); });

  useEffect(() => {
    // On touch, auto-focusing on every channel/DM switch yanks the soft keyboard open unprompted.
    // Desktop keeps the convenience; touch waits for the user to tap the composer.
    if (isTouch) return;
    textareaRef.current?.focus();
  }, [channelId, isTouch]);

  const lastReply = useRef(draftId ? replyingTo : null);
  useEffect(() => {
    if (replyingTo && replyingTo.id !== lastReply.current?.id) textareaRef.current?.focus();
    lastReply.current = replyingTo;
  }, [replyingTo]);

  // Size the textarea: manual drag-height, or auto-grow to content. Runs on content change so
  // it replaces the old per-keystroke reflow that lived inside handleChange.
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (manualHeight !== null) {
      // Fixed height wins over the CSS max-height cap so it can exceed the 3-line auto limit.
      ta.style.height = `${manualHeight}px`;
      ta.style.maxHeight = `${manualHeight}px`;
      ta.style.overflowY = "auto";
      return;
    }
    ta.style.maxHeight = "";
    ta.style.overflowY = "";
    if (SUPPORTS_FIELD_SIZING) {
      // Native sizing — clear any inline height and let CSS field-sizing do it, no measure.
      ta.style.height = "auto";
      return;
    }
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, AUTO_MAX_HEIGHT)}px`;
  }, [content, manualHeight]);

  // The outbox shows its own. These come first: they are older than what the field holds.
  const onTheWay = useMemo(() => (sendsInBackground ? [] : sends.flatMap((send) => send.files.map((file) => ({ file, send })))), [sends, sendsInBackground]);
  const shown = useMemo(() => [...onTheWay.map(({ file }) => file), ...files], [onTheWay, files]);
  function removeShown(index: number) {
    const sent = onTheWay[index];
    if (sent) useComposerSendStore.getState().takeAway(identity, sent.send.id, sent.file);
    else handleFileRemove(index - onTheWay.length);
  }

  /** What stands there now, also for work that began with an earlier drawing of this field. */
  const readNow = (): MentionText => (draftId ? useMobileStore.getState().drafts[draftId] ?? NOTHING_WRITTEN : localNow.current);

  /** `alone`: a sticker or a GIF, which leaves the text there. */
  function emptyField(alone = false) {
    if (!alone) forgetText(identity);
    if (draftId) {
      useMobileStore.getState().updateDraft(draftId, (d) => ({ ...d, ...(alone ? {} : NOTHING_WRITTEN), reply: null }));
    } else {
      // The next conversation has a reply of its own.
      if (!isGone.current) setReplyingTo(null);
      if (!alone) putLocal(NOTHING_WRITTEN);
    }
    if (alone) return;
    undoRef.current = undefined;
    setCommandQuery(null);
  }

  /** In the order it was sent, and before what was written since. */
  function refill(back: Returned) {
    const { written, files: returned, reply } = back;
    if (written.text) write(placeText(identity, back, readNow()));
    if (reply && draftId) useMobileStore.getState().updateDraft(draftId, (d) => ({ ...d, reply: d.reply ?? reply }));
    else if (reply && !replyingTo) setReplyingTo(reply);
    if (returned.length) rearrange((now) => placeFiles(identity, back, now));
  }
  const takeReturned = useEffectEvent(refill);
  useEffect(() => onReturned(identity, (back) => takeReturned(back)), [identity]);

  function focusField() {
    if (!panel) requestAnimationFrame(() => textareaRef.current?.focus());
  }

  /** From here on it belongs to a send, and the field is free for the next message. */
  function begin(send: Pick<ComposerSend, "written" | "files" | "go" | "alone">) {
    let id = -1;
    // First as the field still stands: a channel's bubble flies up from there.
    flushSync(() => {
      id = useComposerSendStore.getState().add(identity, { ...send, reply: replyingTo, hasDraft: !!draftId, toOutbox: sendsInBackground });
    });
    emptyField(!!send.alone);
    handOver(send.files);
    return id;
  }

  /** What it says and answers is fixed now; the files are those that are left when it goes. */
  function sendingOf(text: string): NonNullable<ComposerSend["go"]> {
    const reply = replyingTo?.id;
    return (left, upload, nonce) => sendMessage(text, left, reply, upload, nonce);
  }

  async function handleSend() {
    if (!channelId) return;
    if (!content.trim() && files.length === 0) return;

    const commandResult = files.length === 0 ? executeChatCommand(content) : null;
    if (commandResult && !commandResult.ok) {
      addToast("error", t(commandResult.errorKey));
      return;
    }

    if (commandResult?.ok && !("content" in commandResult)) {
      const held = { id: -1, written: readWritten(), files: [], reply: replyingTo };
      emptyField();
      if (!await executeCommandAction(commandResult)) refill(held);
      else if (commandResult.action !== "search") focusField();
      return;
    }

    const messageContent =
      commandResult?.ok && "content" in commandResult
        ? commandResult.content
        : mentionsToTokens(content, mentions).trim();

    // More can stand here only when some came back from a send that failed: those wait for the next press.
    begin({ written: readWritten(), files: files.slice(0, MAX_ATTACHMENTS_PER_MESSAGE), go: sendingOf(messageContent) });
    focusField();
  }

  /**
   * From the photo editor, together with what the field holds. What the message does not take, or came to the editor
   * meanwhile, stays there.
   */
  function beginPhotos(): Unfinished {
    const written = readNow();
    const held = besidePhotos;
    const go = sendingOf(mentionsToTokens(written.text, written.mentions).trim());
    const id = begin({ written, files: held });
    const store = useComposerSendStore.getState;
    const giveBack = () => store().cancel(identity, id);
    return {
      giveBack,
      send: (finished) => {
        const { change, take } = usePhotoSessionStore.getState();
        const isWanted = store().sends[identity]?.some((send) => send.id === id);
        const taken = isWanted ? fit(finished.map(({ file }) => file), MAX_ATTACHMENTS_PER_MESSAGE - held.length) : [];
        const going = finished.filter(({ file }) => taken.includes(file));
        // Refused, and said so, or the conversation is over: they stay in the editor.
        if (!going.length) {
          change(identity, () => ({ part: null, stopper: null }));
          return giveBack();
        }
        const session = take(identity, going.map((one) => one.id));
        const photos = session && { session, idOf: new Map(going.map((one) => [one.file, one.id])) };
        store().ready(identity, id, { files: [...held, ...taken], photos, go });
        focusField();
      },
    };
  }

  /** A GIF or a sticker: a message of its own, whatever text and files the field holds. */
  function sendAlone(alone: string, go: ComposerSend["go"]) {
    begin({ written: NOTHING_WRITTEN, files: [], alone, go });
    focusField();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (mention.query !== null || hasCommandSuggestion(commandQuery)) {
      if (["Enter", "Tab", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
        return;
      }
    }

    if (e.key === "Escape" && replyingTo) {
      e.preventDefault();
      setReplyingTo(null);
      return;
    }

    // A soft keyboard offers no Shift+Enter, so on touch Enter inserts a newline and the
    // send button is the only way to submit.
    if (e.key === "Enter" && !e.shiftKey && !isTouch) {
      e.preventDefault();
      handleSend();
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    const cursorPos = e.target.selectionStart ?? value.length;
    const edited = edit({ text: value, cursor: cursorPos, undone: isUndo(e.nativeEvent) });
    setCommandQuery(getCommandQuery(value));

    if (channelId && value.length > 0) {
      sendTyping();
    }

    mention.typed(isChatCommand(value) ? null : edited, cursorPos);
  }

  function handleResizeStart(e: React.PointerEvent<HTMLDivElement>) {
    const ta = textareaRef.current;
    if (!ta) return;
    e.preventDefault();
    const startHeight = ta.getBoundingClientRect().height;
    const max = Math.max(MIN_INPUT_HEIGHT, Math.min(MAX_INPUT_HEIGHT, window.innerHeight * MAX_INPUT_RATIO));
    resizeStartRef.current = { startY: e.clientY, startHeight, max, moved: false };
    setIsResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleResizeMove(e: React.PointerEvent<HTMLDivElement>) {
    const start = resizeStartRef.current;
    if (!start) return;
    const delta = start.startY - e.clientY; // drag up → taller
    // Ignore click-jitter: only enter manual mode once it's clearly a drag.
    if (!start.moved && Math.abs(delta) < 3) return;
    start.moved = true;
    setManualHeight(Math.max(MIN_INPUT_HEIGHT, Math.min(start.max, start.startHeight + delta)));
  }

  function handleResizeEnd(e: React.PointerEvent<HTMLDivElement>) {
    if (!resizeStartRef.current) return;
    resizeStartRef.current = null;
    setIsResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleCommandSelect(usage: string) {
    edit({ text: usage, cursor: usage.length });
    setCommandQuery(null);

    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.selectionStart = usage.length;
      textareaRef.current.selectionEnd = usage.length;
    });
  }

  function handleCommandClose() {
    setCommandQuery(null);
  }

  function handleEmojiSelect(emoji: string) {
    const cursorPos = textareaRef.current?.selectionStart ?? content.length;
    const end = textareaRef.current?.selectionEnd ?? cursorPos;
    const newContent = content.slice(0, cursorPos) + emoji + content.slice(end);
    edit({ text: newContent, cursor: cursorPos + emoji.length });
    setShowEmojiPicker(false);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const pos = cursorPos + emoji.length;
        textareaRef.current.selectionStart = pos;
        textareaRef.current.selectionEnd = pos;
        if (!panel) textareaRef.current.focus();
      }
    });
  }

  function handleGifSelect(url: string) {
    if (!channelId) return;
    setShowGifPicker(false);
    const reply = replyingTo?.id;
    sendAlone(url, (_, upload, nonce) => sendMessage(url, [], reply, upload, nonce));
  }

  function handleStickerSelect(sticker: Sticker) {
    if (!sendSticker) return;
    const reply = replyingTo?.id;
    sendAlone(sticker.id, (_files, _upload, nonce) => sendSticker(sticker, reply, nonce));
  }

  useKeyboardPictures(textareaRef, { onSticker: hasStickers ? handleStickerSelect : undefined, onFile: (file) => acceptFiles([file]) });

  if (!channelId) return null;

  if (!canSend) {
    return (
      <div className="input-area">
        <div className="input-box input-box-disabled">
          <span className="input-no-perm">{t("noSendPermission")}</span>
        </div>
      </div>
    );
  }

  // No name here — the tab and the header above both already say where this goes, and spelling
  // it out a third time eats most of the input on a phone.
  const placeholder = t("messagePlaceholder");

  /** Mirrors handleSend's guard — the send button must never be live on a no-op. */
  const hasContent = content.trim().length > 0 || files.length > 0;

  const showSend = isTouch && hasContent;

  const attachmentActions = (
    <div className="mobile-bs-actions-list">
      <button className="mobile-bs-action" onClick={() => pickFrom("camera", cameraInputRef)}>
        <span className="mobile-bs-action-icon">
          <CameraIcon size={18} />
        </span>
        {t("attachCamera")}
      </button>

      <button className="mobile-bs-action" onClick={() => pickFrom("media", mediaInputRef)}>
        <span className="mobile-bs-action-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        </span>
        {t("attachGallery")}
      </button>

      <button className="mobile-bs-action" onClick={() => pickFrom("files", fileInputRef)}>
        <span className="mobile-bs-action-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        </span>
        {t("attachFiles")}
      </button>
    </div>
  );

  return (
    <div className={phoneComposer ? "input-area phone-composer" : "input-area"}>
      {mention.query !== null && mode !== "dm" && (
        <MentionAutocomplete
          query={mention.query}
          participants={participants}
          serverId={serverId}
          onSelect={mention.select}
          onClose={mention.close}
        />
      )}

      {commandQuery !== null && (
        <CommandAutocomplete
          query={commandQuery}
          onSelect={handleCommandSelect}
          onClose={handleCommandClose}
        />
      )}

      {replyingTo && (
        <ReplyBar
          message={replyingTo}
          onCancel={() => setReplyingTo(null)}
        />
      )}

      <FilePreview files={shown} onRemove={removeShown}
        stateOf={(index) => onTheWay[index] && (onTheWay[index].send.stopper ? "going" : "waiting")} />

      {uploadProgress && (
        <UploadProgress
          loaded={uploadProgress.loaded}
          total={uploadProgress.total}
          onCancel={() => useComposerSendStore.getState().stop(identity)}
        />
      )}

      <div className="input-box">
        {!phoneComposer && <div
          className="input-resize-handle"
          data-dragging={isResizing ? "true" : undefined}
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("inputResize")}
          title={t("inputResize")}
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onDoubleClick={() => setManualHeight(null)}
        />}
        <button
          className="input-action-btn composer-attach"
          // Touch only. On a mouse there is one system dialog behind all three choices, so the
          // sheet would ask a question whose answers are identical.
          onPointerDown={(e) => { if (phoneComposer) e.preventDefault(); }}
          aria-expanded={phoneComposer ? attachmentsOpen : undefined}
          onClick={() => {
            if (phoneComposer) {
              if (attachmentsOpen) closePanelBack();
              else openPanel("attachments");
            } else if (isTouch) setShowAttachSheet(true);
            else fileInputRef.current?.click();
          }}
          title={t("attachFile")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="16" />
            <line x1="8" y1="12" x2="16" y2="12" />
          </svg>
        </button>

        {/* No accept: the documents picker, everything the server's whitelist allows. */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={handleFileSelect}
        />
        {/* accept is a hint to the OS picker, never a security boundary — the MIME whitelist
            and the size limit are enforced server-side, the size here too (useComposerFiles). */}
        <input
          ref={mediaInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          style={{ display: "none" }}
          onChange={handlePictureSelect}
        />
        {/* capture opens the camera straight away. Not multiple — a shot is one file. */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={handlePictureSelect}
        />

        {!phoneComposer && (
          <MobileBottomSheet isOpen={showAttachSheet} onClose={() => setShowAttachSheet(false)}>
            {attachmentActions}
          </MobileBottomSheet>
        )}

        <textarea
          ref={textareaRef}
          onFocus={panel ? returnToKeyboard : undefined}
          data-tour={mode === "channel" ? "composer" : undefined}
          value={content}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={placeholder}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
        />

        <div style={{ position: "relative" }}>
          <button
            className="input-action-btn composer-expression"
            title={t(showKeyboard ? "showKeyboard" : "emoji")}
            onPointerDown={(e) => { if (phoneComposer) e.preventDefault(); }}
            onClick={() => {
              if (phoneComposer) {
                if (showKeyboard) textareaRef.current?.focus({ preventScroll: true });
                else openPanel("emoji");
                return;
              }
              setShowGifPicker(false);
              setShowStickerPicker(false);
              setShowEmojiPicker((prev) => !prev);
            }}
          >
            <span className="composer-swap" data-alternate={showKeyboard} aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                <line x1="9" y1="9" x2="9.01" y2="9" />
                <line x1="15" y1="9" x2="15.01" y2="9" />
              </svg>
              {phoneComposer && (
                <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="3" />
                  <path d="M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M9 15h6" />
                </svg>
              )}
            </span>
          </button>
          {showEmojiPicker && (
            <EmojiPicker
              onSelect={handleEmojiSelect}
              onClose={() => setShowEmojiPicker(false)}
              column
            />
          )}
        </div>

        {phoneComposer && (
          <button
            type="button"
            className="input-action-btn composer-camera"
            title={t("attachCamera")}
            aria-label={t("attachCamera")}
            // Goes for the text and the send button, and comes back when nothing is written.
            data-hidden={hasContent}
            inert={hasContent}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => pickFrom("camera", cameraInputRef)}
          >
            <CameraIcon />
          </button>
        )}

        <div style={{ position: "relative" }}>
          {!phoneComposer && <button
            className="input-action-btn input-gif-btn"
            title={t("gif")}
            onClick={() => {
              setShowEmojiPicker(false);
              setShowStickerPicker(false);
              setShowGifPicker((prev) => !prev);
            }}
          >
            GIF
          </button>}
          {showGifPicker && (
            <GifPicker
              onSelect={handleGifSelect}
              onClose={() => setShowGifPicker(false)}
            />
          )}
        </div>

        {hasStickers && !phoneComposer && (
          <div style={{ position: "relative" }}>
            <button
              type="button"
              className="input-action-btn"
              title={t("stickers")}
              aria-label={t("stickers")}
              aria-expanded={showStickerPicker}
              onClick={() => {
                setShowEmojiPicker(false);
                setShowGifPicker(false);
                setShowStickerPicker((prev) => !prev);
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 21H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v7zM14 21v-3a4 4 0 0 1 4-4h3M8 13s1 2 3.5 2M8.5 8.5h.01M15 8.5h.01" />
              </svg>
            </button>
            {showStickerPicker && (
              <StickerPicker
                onSelect={handleStickerSelect}
                onManage={(place) => { setShowStickerPicker(false); setStickerPlace(place); }}
                onClose={() => setShowStickerPicker(false)}
              />
            )}
          </div>
        )}
        {photoEditor && (
          <PhotoEditor sessionKey={identity} maxFiles={photoEditor.maxFiles} maxBytes={photoEditor.maxBytes} hasStickers={hasStickers}
            recipient={mode === "channel" ? `#${channelName}` : channelName}
            caption={{
              // Taken already while the files are made, and still to be seen.
              text: sends.find((send) => !send.go)?.written.text ?? content, read: readWritten, write, edit: (change) => { sendTyping(); return edit(change); },
              mentions: mode === "dm" ? undefined : { serverId, participants },
            }}
            onCamera={photoEditor.openCamera} onAdmit={photoEditor.admit} onSend={beginPhotos} />
        )}
        {stickerPlace && <StickersModal place={stickerPlace} onClose={closeStickers} />}

        {/* Only the artwork persists across swaps. The live action changes immediately. */}
        <div className="composer-primary">
          {showSend ? (
            <button
              type="button"
              className="input-action-btn input-send-btn"
              title={t("sendMessage")}
              aria-label={t("sendMessage")}
              // Keep focus on the textarea so the soft keyboard stays up on send. pointerdown covers
              // touch (mousedown doesn't fire before focus moves on Android), preventing the blur.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => void handleSend()}
            >
              {!phoneComposer && <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13" />
                <polygon points="22 2 15 22 11 13 2 9 22 2" />
              </svg>}
            </button>
          ) : (
            <VoiceRecordButton
              phone={phoneComposer}
              onRecorded={(file) => acceptFiles([file])}
            />
          )}
          {phoneComposer && (
            <span className="composer-swap" data-alternate={showSend} aria-hidden="true">
              <MicrophoneIcon />
              <span className="composer-send">
                <svg className="composer-icon" viewBox="0 0 24 24">
                  <path d="M12 20V4m-7 7 7-7 7 7" />
                </svg>
              </span>
            </span>
          )}
        </div>
      </div>

      {content.length > MAX_MESSAGE_LENGTH - 100 && (
        <span
          className="char-counter"
          data-warn={content.length > MAX_MESSAGE_LENGTH - 50}
          data-danger={content.length > MAX_MESSAGE_LENGTH - 20}
        >
          {MAX_MESSAGE_LENGTH - content.length}
        </span>
      )}
      {pickerProps && <>
        <div ref={slot} className="phone-picker-slot" {...pickerProps} data-snap={snap || undefined} aria-hidden="true" />
        {createPortal(
          <div
            ref={sheet}
            inert={closing}
            className="phone-picker-drawer"
            {...pickerProps}
          >
            <div className="mobile-bottom-sheet-handle" aria-hidden="true" />
            <div className="phone-picker-content">
              {panel === "attachments" && attachmentActions}
              {expressionsOpen && (
                <PhoneExpressionPicker
                  tab={panel}
                  searching={pickerProps["data-mode"] === "search"}
                  onTab={openPanel}
                  onSearch={toggleSearch}
                  onEmoji={handleEmojiSelect}
                  onGif={handleGifSelect}
                  onSticker={hasStickers ? handleStickerSelect : undefined}
                  onManageStickers={(place) => { closePanel(); setStickerPlace(place); }}
                  onClose={closePanel}
                />
              )}
            </div>
          </div>,
          document.body,
        )}
      </>}
    </div>
  );
}

export default MessageInput;
