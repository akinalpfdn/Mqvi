import { useTranslation } from "react-i18next";

export type PhotoTool = "crop" | "stamps" | "text" | "draw";
const TOOLS: { tool: PhotoTool; label: string; icon: string }[] = [
  { tool: "crop", label: "photoCrop", icon: "M6 2v16h16M2 6h16v16" },
  { tool: "stamps", label: "photoStamps", icon: "M14 21H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v7zM14 21v-3a4 4 0 0 1 4-4h3M8 13s1 2 3.5 2M8.5 8.5h.01M15 8.5h.01" },
  { tool: "text", label: "photoText", icon: "M5 7V4h14v3M12 4v16M9 20h6" },
  { tool: "draw", label: "photoDraw", icon: "M4 20l1-5L16 4l4 4L9 19zM14 6l4 4" },
];

type Props = {
  onLeave: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Absent where there is nothing to work on, as with a video. */
  onTool?: (tool: PhotoTool) => void;
  isDrawing: boolean;
};

export default function PhotoTop({ onLeave, onUndo, onRedo, onTool, isDrawing }: Props) {
  const { t } = useTranslation("chat");
  return (
    <header className="photo-top">
      <button type="button" className="shot-btn" aria-label={t("common:close")} onClick={onLeave}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
      </button>
      {(onUndo || onRedo) && <>
        <button type="button" className="shot-btn" disabled={!onUndo} aria-label={t("photoUndo")} title={t("photoUndo")} onClick={onUndo}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5 4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
        </button>
        <button type="button" className="shot-btn" disabled={!onRedo} aria-label={t("photoRedo")} title={t("photoRedo")} onClick={onRedo}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m16 5 4 4-4 4M20 9H10a6 6 0 0 0 0 12h3" /></svg>
        </button>
      </>}
      {onTool && !isDrawing && TOOLS.map(({ tool, label, icon }) => (
        <button key={tool} type="button" className="shot-btn photo-tool" aria-label={t(label)} title={t(label)} onClick={() => onTool(tool)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
        </button>
      ))}
    </header>
  );
}
