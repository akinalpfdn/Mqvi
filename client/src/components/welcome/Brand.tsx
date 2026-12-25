import { useTranslation } from "react-i18next";
import { useChats } from "./chatsContext";

/** The name in the top bar. It leads back to the start of the story. */
export default function Brand({ isHidden }: { isHidden?: boolean }) {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  return (
    <button type="button" className="welcome-brand" data-fold disabled={isHidden} aria-label={t("toStart")} onClick={() => chats?.go("start")}>
      <img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span>
    </button>
  );
}
