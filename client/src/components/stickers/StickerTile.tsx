import type { Sticker } from "../../types";
import MarkIcon from "./MarkIcon";
import StickerPicture from "./StickerPicture";

type StickerTileProps = {
  sticker: Sticker;
  label: string;
  /** Undefined: a press opens the sticker's menu. Else it marks the sticker or takes the mark off. */
  isMarked?: boolean;
  onPress: (e: React.MouseEvent) => void;
};

/** One sticker of the editor's grids. */
export default function StickerTile({ sticker, label, isMarked, onPress }: StickerTileProps) {
  const marks = isMarked !== undefined;
  return (
    <button type="button" className="sticker-cell" aria-label={label} aria-haspopup={marks ? undefined : "menu"} aria-pressed={isMarked}
      onClick={onPress} onContextMenu={(e) => { if (marks) e.preventDefault(); else onPress(e); }}>
      <StickerPicture sticker={sticker} label="" />
      {marks && <MarkIcon kind={isMarked ? "on" : "off"} />}
    </button>
  );
}
