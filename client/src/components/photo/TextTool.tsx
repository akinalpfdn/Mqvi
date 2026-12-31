import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import type { Align, Backdrop, Label } from "../../utils/photoEdit";
import { readableOn } from "../../utils/photoPaint";
import ColourRow from "./ColourRow";

const ALIGNS: Align[] = ["center", "left", "right"];
const ALIGN_ICONS: Record<Align, string> = { left: "M4 6h16M4 12h10M4 18h14", center: "M4 6h16M7 12h10M5 18h14", right: "M4 6h16M10 12h10M6 18h14" };
const BACKDROPS: Backdrop[] = ["none", "solid", "soft"];
const MAX_TEXT = 300;

export type Written = Pick<Label, "text" | "color" | "backdrop" | "align"> & { /** CSS px on the screen. */ size: number };

const next = <T,>(list: T[], now: T): T => list[(list.indexOf(now) + 1) % list.length];

/** Writes on the photo. An empty text takes itself away. */
export default function TextTool({ first, onDone }: { first: Written; onDone: (written: Written) => void }) {
  const { t } = useTranslation("chat");
  const [written, setWritten] = useState(first);
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, color, backdrop, align, size } = written;
  // Leaving the field keeps what was written: undo takes it away.
  const done = () => onDone(written);
  useBackHandler(done);

  useEffect(() => {
    const el = field.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text, size]);

  const plate = backdrop === "solid" ? color : backdrop === "soft" ? (readableOn(color) === "#ffffff" ? "rgba(255,255,255,.55)" : "rgba(0,0,0,.55)") : "transparent";
  const ink = backdrop === "solid" ? readableOn(color) : color;
  const keep = (e: React.PointerEvent) => e.preventDefault(); // the keyboard stays up

  return (
    <div className="photo-text" role="dialog" aria-label={t("photoText")} onPointerDown={(e) => { if (e.target === e.currentTarget) done(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); done(); } }}>
      <div className="photo-row photo-ends">
        <button type="button" className="shot-btn" aria-label={t(`photoAlign_${align}`)} title={t(`photoAlign_${align}`)} onPointerDown={keep}
          onClick={() => setWritten({ ...written, align: next(ALIGNS, align) })}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ALIGN_ICONS[align]} /></svg>
        </button>
        <button type="button" className="shot-btn" data-on={backdrop !== "none"} aria-label={t(`photoBackdrop_${backdrop}`)} title={t(`photoBackdrop_${backdrop}`)}
          onPointerDown={keep} onClick={() => setWritten({ ...written, backdrop: next(BACKDROPS, backdrop) })}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM8 16l4-8 4 8M9.5 13h5" /></svg>
        </button>
        <button type="button" className="shot-done" onClick={done}>{t("photoDone")}</button>
      </div>
      <textarea ref={field} rows={1} maxLength={MAX_TEXT} value={text} placeholder={t("photoTextPlaceholder")} aria-label={t("photoText")}
        style={{ fontSize: size, color: ink, background: plate, textAlign: align }}
        onChange={(e) => setWritten({ ...written, text: e.target.value })} />
      <div className="photo-text-foot">
        <input type="range" min={14} max={72} step={1} value={size} aria-label={t("photoTextSize")} onChange={(e) => setWritten({ ...written, size: Number(e.target.value) })} />
        <ColourRow value={color} onChange={(c) => setWritten({ ...written, color: c })} />
      </div>
    </div>
  );
}
