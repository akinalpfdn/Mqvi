import { useTranslation } from "react-i18next";
import LoadingIndicator from "../shared/LoadingIndicator";

/** Over the editor while its files are made. Only a video takes long enough for a number and a way out. */
export default function BusyScreen({ part, onStop }: { part: number; onStop: () => void }) {
  const { t } = useTranslation("chat");
  const percent = Math.min(99, Math.floor(part * 100));
  return (
    <div className="photo-busy" role="progressbar" aria-label={t("videoPreparing")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <LoadingIndicator decorative />
      <p>{t("videoPreparing")} <span>{t("videoPercent", { percent })}</span></p>
      <button type="button" className="photo-text-btn" onClick={onStop}>{t("common:cancel")}</button>
    </div>
  );
}
