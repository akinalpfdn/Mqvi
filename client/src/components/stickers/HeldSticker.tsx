/** HeldSticker — what a long press on a sticker in the phone's drawer opens: the sticker large, to group or to delete. */

import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { useStickerStore } from "../../stores/stickerStore";
import type { Sticker } from "../../types";
import StickerPicture from "./StickerPicture";
import StickerSheet from "./StickerSheet";

type HeldStickerProps = {
  sticker: Sticker;
  /** The pack it was pressed in, if it was in one. */
  packId?: string;
  onClose: () => void;
};

function HeldSticker({ sticker, packId, onClose }: HeldStickerProps) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const library = useStickerStore((s) => s.library);
  const { addToPack, takeFromPack, remove } = useStickerStore.getState();
  const from = library?.packs.find((p) => p.id === packId);

  async function handleDelete() {
    if (await confirm({ message: t("stickerDeleteConfirm", { count: 1 }), confirmLabel: t("common:delete"), danger: true })) {
      onClose();
      await remove([sticker.id]);
    }
  }

  return (
    <StickerSheet title={from?.name ?? t("sticker")} onClose={onClose}>
      <div className="sticker-card-picture"><StickerPicture sticker={sticker} label={t("sticker")} /></div>
      <div className="mobile-bs-actions-list">
        {library?.packs.filter((p) => !p.sticker_ids.includes(sticker.id)).map((p) => (
          <button type="button" key={p.id} className="mobile-bs-action" onClick={() => { onClose(); void addToPack(p.id, [sticker.id]); }}>
            {t("stickerAddTo", { pack: p.name })}
          </button>
        ))}
        {from && (
          <button type="button" className="mobile-bs-action" onClick={() => { onClose(); void takeFromPack(from.id, [sticker.id]); }}>
            {t("stickerTakeOut")}
          </button>
        )}
        <button type="button" className="mobile-bs-action destructive" onClick={() => void handleDelete()}>{t("common:delete")}</button>
      </div>
    </StickerSheet>
  );
}

export default HeldSticker;
