/**
 * P2PParticipant — one side of a DM voice call: avatar, name and the speaking ring, in the voice
 * room's participant layout (VoiceParticipantTile). The other party's avatar opens their profile card.
 */

import UserAvatarButton from "../shared/UserAvatarButton";
import { resolveAssetUrl } from "../../utils/constants";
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
        {/* Drawn as the channel tile draws it: filling its circle, which the layout sizes (smaller on phones). */}
        <div className={`voice-participant-avatar${isSpeaking ? " speaking" : ""}`}>
          {avatarUrl ? (
            <img src={resolveAssetUrl(avatarUrl)} alt={name} className="voice-participant-photo" />
          ) : (
            name.charAt(0).toUpperCase()
          )}
        </div>
      </UserAvatarButton>
      <span className="voice-participant-name">{name}</span>
    </div>
  );
}

export default P2PParticipant;
