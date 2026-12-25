import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useChats } from "./chatsContext";
import DownloadButton from "./DownloadButton";
import type { InfoMessage } from "./infoChats";
import Stores from "./Stores";

/** The button under a message. */
export default function InfoAction({ action }: { action: NonNullable<InfoMessage["action"]> }) {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  if (action === "register") return <Link className="welcome-button welcome-info-action" to="/register">{t("register")}</Link>;
  if (action === "download") {
    return (
      <>
        <DownloadButton className="welcome-button welcome-info-action" />
        <Stores />
      </>
    );
  }
  return (
    <button type="button" className="welcome-button welcome-button-quiet welcome-info-action" onClick={() => chats?.go(action)}>
      {t(`info.${action}.open`)}
    </button>
  );
}
