/**
 * UserAvatarButton — makes another user's avatar open their profile card, the app-wide rule.
 *
 * It sits inside rows that have actions of their own (open a DM, jump to a message, start a drag),
 * and a press on the avatar must reach none of them: the click and double click stop here, and a
 * drag that would start on the avatar is cancelled. Being draggable itself is what makes that
 * possible — the browser starts a drag from the nearest draggable element, which is now this one.
 *
 * A span with the button role, not a <button>: many of those rows are buttons themselves, and a
 * button inside a button is invalid markup.
 */

import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { useProfileCardStore } from "../../stores/profileCardStore";
import type { User } from "../../types";

type UserAvatarButtonProps = {
  /**
   * No user (an unknown or missing author) or a deleted one: the avatar is shown as is, with nothing
   * to open. A deleted account's row still holds its old name and avatar, which the card would show.
   */
  user: User | null | undefined;
  /** Accessible name; the user's display name. */
  label: string;
  description?: string;
  className?: string;
  children: ReactNode;
};

function UserAvatarButton({ user, label, description, className, children }: UserAvatarButtonProps) {
  const openCard = useProfileCardStore((s) => s.open);

  // deleted_at read directly: utils/deletedUser pulls in i18n, which this leaf does not need.
  if (!user || user.deleted_at) return <>{children}</>;
  const target = user;

  function open(e: MouseEvent<HTMLSpanElement> | KeyboardEvent<HTMLSpanElement>) {
    e.stopPropagation();
    e.preventDefault();
    openCard(target, e.currentTarget.getBoundingClientRect(), e.currentTarget);
  }

  return (
    <span
      role="button"
      tabIndex={0}
      className={className ? `user-avatar-btn ${className}` : "user-avatar-btn"}
      aria-label={label}
      aria-description={description}
      title={description ? `${label} · ${description}` : label}
      draggable
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") open(e);
      }}
    >
      {children}
    </span>
  );
}

export default UserAvatarButton;
