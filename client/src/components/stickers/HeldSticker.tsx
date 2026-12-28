/** HeldSticker — what a long press on a sticker in the phone's drawer opens: the sticker large, to move or to delete. */

import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import type { Sticker } from "../../types";
import StickerPicture from "./StickerPicture";
import StickerSheet from "./StickerSheet";

type HeldStickerProps = {
  sticker: Sticker;
  /** The pack it was pressed in; the recent ones do not say. */
  packId?: string;
  onClose: () => void;
};

function HeldSticker({ sticker, packId, onClose }: HeldStickerProps) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const library = useStickerStore((s) => s.library);
  const { moveSticker, removeSticker } = useStickerStore.getState();
  const from = library?.packs.find((p) => p.id === packId) ?? findSticker(library, sticker.id)?.pack;

  async function handleDelete(pack: string) {
    if (await confirm({ message: t("stickerDeleteConfirm"), confirmLabel: t("common:delete"), danger: true })) {
      onClose();
      await removeSticker(pack, sticker.id);
    }
  }

  return (
    <StickerSheet title={from?.name ?? t("sticker")} onClose={onClose}>
      <div className="sticker-card-picture"><StickerPicture sticker={sticker} label={t("sticker")} /></div>
      {from && (
        <div className="mobile-bs-actions-list">
          {library?.packs.filter((p) => p.id !== from.id).map((p) => (
            <button type="button" key={p.id} className="mobile-bs-action" onClick={() => { onClose(); void moveSticker(from.id, sticker.id, p.id); }}>
              {t("stickerMoveTo", { pack: p.name })}
            </button>
          ))}
          <button type="button" className="mobile-bs-action destructive" onClick={() => void handleDelete(from.id)}>{t("common:delete")}</button>
        </div>
      )}
    </StickerSheet>
  );
}

export default HeldSticker;
