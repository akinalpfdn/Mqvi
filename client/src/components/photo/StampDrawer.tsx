import { useEffect, useState } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useSheetPull } from "../../hooks/useSheetPull";
import type { Sticker } from "../../types";
import PhoneExpressionPicker from "../chat/PhoneExpressionPicker";
import "../chat/PhoneChat.css";

type Props = {
  onEmoji: (emoji: string) => void;
  /** Absent where there are no stickers. */
  onSticker?: (sticker: Sticker) => void;
  onManageStickers: (place: string) => void;
  onClose: () => void;
};

/** Emoji and stickers to put on the photo, in the drawer the message field has. */
export default function StampDrawer({ onEmoji, onSticker, onManageStickers, onClose }: Props) {
  const [tab, setTab] = useState<"emoji" | "gif" | "sticker">(onSticker ? "sticker" : "emoji");
  const [isSearching, setIsSearching] = useState(false);
  const { sheet } = useSheetPull(true, onClose);
  const step = () => (isSearching ? setIsSearching(false) : onClose());
  useBackHandler(step);
  useEffect(() => {
    // The page's own Escape would leave the whole editor.
    const el = sheet.current;
    el?.focus({ preventScroll: true });
  }, [sheet]);

  return (
    <>
      <div className="photo-behind" onClick={onClose} />
      <div ref={sheet} tabIndex={-1} className="phone-picker-drawer" data-enter data-mode={isSearching ? "search" : "open"}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); step(); } }}>
        <div className="mobile-bottom-sheet-handle" aria-hidden="true" />
        <div className="phone-picker-content">
          <PhoneExpressionPicker tab={tab} searching={isSearching} onTab={setTab} onSearch={() => setIsSearching(!isSearching)}
            onEmoji={onEmoji} onSticker={onSticker} onManageStickers={onManageStickers} onClose={onClose} />
        </div>
      </div>
    </>
  );
}
