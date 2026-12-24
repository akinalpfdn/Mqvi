import { useTranslation } from "react-i18next";
import { LINES, type LineId } from "./story";

/** The whole conversation for screen readers. The drawn app is hidden from them. */
export default function Transcript({ lines }: { lines: LineId[] }) {
  const { t } = useTranslation("welcome");
  return (
    <ol className="welcome-unseen">
      {lines.map((id) => <li key={id}>{t(LINES[id])}: {t(`lines.${id}`)}</li>)}
    </ol>
  );
}
