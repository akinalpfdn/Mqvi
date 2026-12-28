/** StickerSheet — where a sticker or the packs open: a sheet from the bottom on phones, a dialog elsewhere. */

import type { ReactNode } from "react";
import { useUIStore } from "../../stores/uiStore";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import Modal from "../shared/Modal";
import "./stickers.css";

type StickerSheetProps = { title: string; onClose: () => void; children: ReactNode };

function StickerSheet({ title, onClose, children }: StickerSheetProps) {
  const isPhone = useUIStore((s) => s.singleConversation);
  if (!isPhone) return <Modal isOpen onClose={onClose} title={title}>{children}</Modal>;
  return (
    <MobileBottomSheet isOpen expanded onClose={onClose}>
      <section className="sticker-sheet" role="dialog" aria-label={title} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <h2 className="sticker-sheet-title">{title}</h2>
        {children}
      </section>
    </MobileBottomSheet>
  );
}

export default StickerSheet;
