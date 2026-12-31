import { useTranslation } from "react-i18next";
import type { Tool } from "../../utils/photoEdit";
import ColourRow from "./ColourRow";
import type { Brush } from "./PhotoStage";

const TOOLS: { tool: Tool; label: string; icon: string }[] = [
  { tool: "pen", label: "photoPen", icon: "M4 20l1-5L16 4l4 4L9 19zM14 6l4 4" },
  { tool: "marker", label: "photoMarker", icon: "M9 14l-3 3v3h4l2-2M9 14l7-10 5 4-8 10zM3 21h18" },
  { tool: "eraser", label: "photoEraser", icon: "M8 20h12M5 15l9-10 6 5-9 10H8l-3-3zM10 10l6 5" },
];

export default function DrawPanel({ brush, onChange, onDone }: { brush: Brush; onChange: (brush: Brush) => void; onDone: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <div className="photo-panel">
      {brush.tool !== "eraser" && <ColourRow value={brush.color} onChange={(color) => onChange({ ...brush, color })} />}
      <div className="photo-row">
        <div className="photo-tools" role="radiogroup" aria-label={t("photoDraw")}>
          {TOOLS.map(({ tool, label, icon }) => (
            <button key={tool} type="button" role="radio" className="shot-btn" aria-checked={brush.tool === tool} aria-label={t(label)} title={t(label)}
              onClick={() => onChange({ ...brush, tool })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
            </button>
          ))}
        </div>
        <input type="range" min={2} max={44} step={1} value={brush.width} aria-label={t("photoThickness")}
          onChange={(e) => onChange({ ...brush, width: Number(e.target.value) })} />
        <span className="photo-dot" aria-hidden="true" style={{ "--dot": `${brush.width}px`, "--colour": brush.tool === "eraser" ? "#ffffff" : brush.color } as React.CSSProperties} />
        <button type="button" className="shot-done" onClick={onDone}>{t("photoDone")}</button>
      </div>
    </div>
  );
}
