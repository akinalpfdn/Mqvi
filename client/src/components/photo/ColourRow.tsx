import { useTranslation } from "react-i18next";

/** What people draw and write with: not the theme's, it goes out with the photo. */
const COLOURS = ["#ffffff", "#000000", "#ff3b30", "#ff9500", "#ffd60a", "#34c759", "#32ade6", "#0a63ff", "#af52de", "#ff5fa2", "#8e5a33", "#8e8e93"];

export default function ColourRow({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useTranslation("chat");
  return (
    <div className="photo-colours" role="radiogroup" aria-label={t("photoColour")}>
      {COLOURS.map((color, i) => (
        <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={t("photoColourNumber", { number: i + 1 })}
          style={{ "--colour": color } as React.CSSProperties} onPointerDown={(e) => e.preventDefault()} onClick={() => onChange(color)} />
      ))}
    </div>
  );
}
