/**
 * DropZoneOverlay — Visual drop zones shown during tab drag.
 *
 * Pure visual (pointer-events: none). All drag events are handled
 * by the parent PanelView which passes activeZone as a prop.
 */

export type DropZone = "left" | "right" | "top" | "bottom" | "center";

type DropZoneOverlayProps = {
  activeZone: DropZone | null;
};

const ZONES: DropZone[] = ["left", "right", "top", "bottom", "center"];

function DropZoneOverlay({ activeZone }: DropZoneOverlayProps) {
  if (!activeZone) return null;

  return (
    <div className="drop-zone-overlay active">
      {ZONES.map((zone) => (
        <div
          key={zone}
          className={`drop-zone drop-zone-${zone}${activeZone === zone ? " highlight" : ""}`}
        />
      ))}
    </div>
  );
}

export default DropZoneOverlay;
