import { useTranslation } from "react-i18next";
import VoiceTile from "../VoiceTile";

/** A voice room with friends in it. */
export default function RoomArt() {
  const { t } = useTranslation("welcome");
  return (
    <div className="welcome-art-room">
      <VoiceTile name={t("friend")} isSpeaking />
      <VoiceTile name={t("info.people.second")} />
      <VoiceTile name={t("info.people.third")} isMuted />
      <VoiceTile name={t("you")} />
    </div>
  );
}
