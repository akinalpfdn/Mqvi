import { useTranslation } from "react-i18next";
import Glyph from "./Glyph";
import { LINES, type Line } from "./story";

/** The conversation as the hand carries it to the other half of the screen. */
export default function DragCard({ lines }: { lines: Line[] }) {
  const { t } = useTranslation("welcome");
  return (
    <div className="panel-preview-card panel-lifted welcome-drag-card">
      <strong><Glyph name="message" size={13} className="tab-icon" />{t("friend")}</strong>
      {lines.slice(-4).map(({ id }) => (
        <span key={id} data-side={LINES[id] === "you" ? "out" : "in"}>{t(`lines.${id}`)}</span>
      ))}
    </div>
  );
}
