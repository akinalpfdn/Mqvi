/** MessageReactions — Renders emoji reaction buttons and add-reaction picker. */

import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import EmojiPicker from "../shared/EmojiPicker";
import type { ChatMessage } from "../../hooks/useChatContext";

type MessageReactionsProps = {
  message: ChatMessage;
  pickerSource: "bar" | "hover" | null;
  onPickerToggle: () => void;
  onPickerClose: () => void;
  onReaction: (emoji: string) => void;
};

function MessageReactions({
  message,
  pickerSource,
  onPickerToggle,
  onPickerClose,
  onReaction,
}: MessageReactionsProps) {
  const { t } = useTranslation("chat");
  const currentUser = useAuthStore((s) => s.user);

  const bar = useRef<HTMLDivElement>(null);
  const previous = useRef(message);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = message;
    if (!currentUser || !bar.current || before.id !== message.id || before.reactions === message.reactions) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // React only to a change in our membership, never to scrolling into history.
    const previousMine = new Set(before.reactions?.filter((r) => r.users.includes(currentUser.id)).map((r) => r.emoji));
    message.reactions?.forEach(({ emoji, users }, index) => {
      const wasMine = previousMine.has(emoji);
      const mine = users.includes(currentUser.id);
      const button = bar.current?.children[index];
      if (button instanceof HTMLElement && mine !== wasMine) button.dataset.burst = mine ? "add" : "remove";
    });
  }, [currentUser, message]);

  const hasReactions = message.reactions && message.reactions.length > 0;
  if (!hasReactions && pickerSource !== "bar") return null;

  return (
    <div ref={bar} className="msg-reactions">
      {message.reactions?.map((reaction) => {
        const isActive = currentUser
          ? reaction.users.includes(currentUser.id)
          : false;

        return (
          <button
            key={reaction.emoji}
            className={`msg-reaction-btn${isActive ? " active" : ""}`}
            onClick={() => onReaction(reaction.emoji)}
            aria-pressed={isActive}
            onAnimationEnd={(event) => {
              if (event.animationName === "reaction-ring") delete event.currentTarget.dataset.burst;
            }}
            title={reaction.users.length.toString()}
          >
            <span className="msg-reaction-emoji">{reaction.emoji}</span>
            <span className="msg-reaction-count">{reaction.count}</span>
          </button>
        );
      })}

      <div className="msg-reaction-add-wrap">
        <button
          className="msg-reaction-add"
          onClick={onPickerToggle}
          title={t("addReaction")}
        >
          +
        </button>
        {pickerSource === "bar" && (
          <EmojiPicker
            onSelect={onReaction}
            onClose={onPickerClose}
            column
          />
        )}
      </div>
    </div>
  );
}

export default MessageReactions;
