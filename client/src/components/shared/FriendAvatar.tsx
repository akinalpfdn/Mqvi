import { useTranslation } from "react-i18next";
import { useBlockStore } from "../../stores/blockStore";
import { friendStatus, useFriendStore } from "../../stores/friendStore";
import type { User, UserStatus } from "../../types";
import { authorAvatarURL } from "../../utils/deletedUser";
import Avatar from "./Avatar";
import UserAvatarButton from "./UserAvatarButton";

const colors: Record<UserStatus, string> = {
  online: "status-on", idle: "status-idle", dnd: "status-dnd", offline: "status-off",
};

type Props = {
  user: User | null;
  label: string;
  size: number;
  showStatus: boolean;
  className?: string;
};

export default function FriendAvatar({ user, label, size, showStatus, className }: Props) {
  const { t } = useTranslation("common");
  const id = showStatus && !user?.deleted_at ? user?.id : undefined;
  const blocked = useBlockStore((s) => !!id && s.blockedUserIds.includes(id));
  // A DM can outlive the friendship. Never fall back to the DM's cached user status.
  const status = useFriendStore((s) => id && !blocked ? friendStatus(s, id) : undefined);
  return (
    <UserAvatarButton user={user} label={label} description={status ? t(status) : undefined}
      className={className ? `friend-avatar ${className}` : "friend-avatar"}>
      <Avatar name={label} avatarUrl={authorAvatarURL(user)} size={size} />
      {status && <span aria-hidden="true" className={`member-status ${colors[status]}`} />}
    </UserAvatarButton>
  );
}
