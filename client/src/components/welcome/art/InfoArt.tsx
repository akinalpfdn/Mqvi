import type { ArtId } from "../infoChats";
import NumbersArt from "./NumbersArt";
import PermissionsArt from "./PermissionsArt";
import RoomArt from "./RoomArt";
import ShareArt from "./ShareArt";
import ThemesArt from "./ThemesArt";
import VoiceMessageArt from "./VoiceMessageArt";

/** The drawing in a message. The themes work; the others are pictures, so nothing in them can be reached. */
export default function InfoArt({ id }: { id: ArtId }) {
  if (id === "themes") return <ThemesArt />;
  if (id === "numbers") return <NumbersArt />;
  return (
    <div className="welcome-art" inert>
      {id === "room" && <RoomArt />}
      {id === "voiceMessage" && <VoiceMessageArt />}
      {id === "permissions" && <PermissionsArt />}
      {id === "share" && <ShareArt />}
    </div>
  );
}
