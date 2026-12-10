/**
 * P2PParticipant — one side of a DM voice call: avatar, name and the speaking ring, in the voice
 * room's participant layout (VoiceParticipantTile). The other party's avatar opens their profile card.
 */

import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import type { User } from "../../types";

type P2PParticipantProps = {
  name: string;
  avatarUrl?: string | null;
  isSpeaking: boolean;
  /** The other party; omitted for your own side, which opens nothing. */
  user?: User | null;
};

function P2PParticipant({ name, avatarUrl, isSpeaking, user }: P2PParticipantProps) {
  return (
    <div className="voice-participant">
      <UserAvatarButton user={user} label={name}>
        <div className={`voice-participant-avatar${isSpeaking ? " speaking" : ""}`}>
          <Avatar name={name} avatarUrl={avatarUrl ?? undefined} size={128} isCircle />
        </div>
      </UserAvatarButton>
      <span className="voice-participant-name">{name}</span>
    </div>
  );
}

export default P2PParticipant;
