/** StickerSheet — where a sticker or the packs open: a sheet from the bottom on phones, a dialog elsewhere. */

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores/uiStore";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import Modal from "../shared/Modal";
import { BackIcon, CloseIcon } from "./StickerIcons";
import "./stickers.css";

type StickerSheetProps = {
  title: string;
  onClose: () => void;
  /** What Escape and the phone's Back do instead of closing. A phone then shows a cross that does the same. */
  onStep?: () => void;
  /** Shows an arrow before the title. */
  onBack?: () => void;
  /** Buttons after the title. */
  actions?: ReactNode;
  children: ReactNode;
};

function StickerSheet({ title, onClose, onStep, onBack, actions, children }: StickerSheetProps) {
  const { t } = useTranslation("common");
  const isPhone = useUIStore((s) => s.singleConversation);
  const back = onBack && (
    <button type="button" className="sticker-head-btn" aria-label={t("back")} title={t("back")} onClick={onBack}><BackIcon /></button>
  );
  const step = onStep ?? onClose;
  if (!isPhone) return <Modal isOpen onClose={onClose} onStep={step} title={title} before={back} actions={actions}>{children}</Modal>;
  return (
    <MobileBottomSheet isOpen expanded onClose={onClose} onBack={step}>
      <section className="sticker-sheet" role="dialog" aria-label={title} onKeyDown={(e) => { if (e.key === "Escape") step(); }}>
        <header className="sticker-sheet-head">
          {back ?? (onStep && (
            <button type="button" className="sticker-head-btn" aria-label={t("close")} onClick={onStep}><CloseIcon /></button>
          ))}
          <h2 className="sticker-sheet-title" dir="auto">{title}</h2>
          {actions}
        </header>
        {children}
      </section>
    </MobileBottomSheet>
  );
}

export default StickerSheet;
