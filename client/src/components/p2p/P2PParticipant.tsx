/**
 * P2PParticipant — one side of a DM voice call: avatar, name and the speaking ring, in the voice
 * room's participant layout (VoiceParticipantTile).
 */

import Avatar from "../shared/Avatar";

type P2PParticipantProps = {
  name: string;
  avatarUrl?: string | null;
  isSpeaking: boolean;
};

function P2PParticipant({ name, avatarUrl, isSpeaking }: P2PParticipantProps) {
  return (
    <div className="voice-participant">
      <div className={`voice-participant-avatar${isSpeaking ? " speaking" : ""}`}>
        <Avatar name={name} avatarUrl={avatarUrl ?? undefined} size={128} isCircle />
      </div>
      <span className="voice-participant-name">{name}</span>
    </div>
  );
}

export default P2PParticipant;
