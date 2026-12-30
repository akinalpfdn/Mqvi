import { useTranslation } from "react-i18next";
import LoadingIndicator from "../shared/LoadingIndicator";
import type { Taken } from "./useShotCamera";

type Props = { taken: Taken[]; /** Files on their way from the gallery. */ arriving: number; onRemove: (shot: Taken) => void };

/** What was shot so far, the newest at the end. */
export default function ShotStrip({ taken, arriving, onRemove }: Props) {
  const { t } = useTranslation("chat");
  return (
    <ul className="shot-strip" aria-label={t("shotTaken")}>
      {taken.map((shot) => (
        <li key={shot.id} ref={shot === taken.at(-1) ? (el) => { el?.scrollIntoView?.({ block: "nearest", inline: "end" }); } : undefined}>
          {shot.isVideo
            // The fragment paints the first frame before anything plays.
            ? <video src={`${shot.url}#t=0.1`} preload="metadata" muted playsInline aria-label={shot.media.name} />
            : <img src={shot.url} alt={shot.media.name} decoding="async" />}
          <button type="button" aria-label={t("shotRemove")} title={t("shotRemove")} onClick={() => onRemove(shot)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
        </li>
      ))}
      {Array.from({ length: arriving }, (_, i) => <li key={`arriving-${i}`} className="shot-arriving"><LoadingIndicator /></li>)}
    </ul>
  );
}
