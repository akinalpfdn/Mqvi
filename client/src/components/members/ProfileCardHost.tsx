/**
 * ProfileCardHost — draws the card opened through the profile card store. Mounted once per layout.
 */

import { useProfileCardStore } from "../../stores/profileCardStore";
import MemberCard from "./MemberCard";

function ProfileCardHost() {
  const target = useProfileCardStore((s) => s.target);
  const close = useProfileCardStore((s) => s.close);

  if (!target) return null;
  return (
    <MemberCard
      key={target.user.id}
      user={target.user}
      source={target.source}
      position={{ top: target.top, left: target.left }}
      onClose={close}
    />
  );
}

export default ProfileCardHost;
