import type { HTMLAttributes, ReactNode } from "react";
import { identityToUser } from "../../utils/identityUser";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";

type Props = Omit<HTMLAttributes<HTMLDivElement>, "className"> & {
  person: { user_id: string; username: string; display_name: string | null; avatar_url: string | null };
  detail?: string;
  className?: string;
  /** What can be done about them, at the row's end. */
  children?: ReactNode;
};

/** Somebody who is not a friend yet: the friend row's look, with the profile behind the avatar. */
export default function PersonRow({ person, detail, className, children, ...row }: Props) {
  const name = person.display_name || person.username;
  return (
    <div className={className ? `fi-item ${className}` : "fi-item"} {...row}>
      <div className="fi-info">
        <UserAvatarButton user={identityToUser(person)} label={name}>
          <Avatar name={name} avatarUrl={person.avatar_url} size={36} />
        </UserAvatarButton>
        <div className="fi-text">
          <span className="fi-name">{name}</span>
          <span className="fi-username">@{person.username}</span>
          {detail && <span className="fi-status">{detail}</span>}
        </div>
      </div>
      <div className="fi-actions">{children}</div>
    </div>
  );
}
