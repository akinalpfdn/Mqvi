import { useTranslation } from "react-i18next";
import animation from "../../assets/mqvi-loader.svg";

/** Use decorative when the surrounding control already announces its busy state. */
export default function LoadingIndicator({ decorative = false }: { decorative?: boolean }) {
  const { t } = useTranslation("common");
  return (
    <img className="loading-indicator" src={animation} alt={decorative ? "" : t("loading")} draggable={false} />
  );
}
