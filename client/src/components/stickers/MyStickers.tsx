/** MyStickers — everything the user saved, newest first: adding, the packs, and the way to edit. */

import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { canFindStickers } from "../../native/stickerFinder";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import { useUIStore } from "../../stores/uiStore";
import type { Sticker, StickerLibrary } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import AddPictures from "./AddPictures";
import Growing from "./Growing";
import { Sortable, SortableItem } from "./Sortable";
import { FindIcon, PackIcon, PlusIcon } from "./StickerIcons";
import StickerTile from "./StickerTile";
import type { OpenMenu } from "./StickersModal";

type MyStickersProps = {
  library: StickerLibrary;
  /** Pictures on their way here. */
  adding: number;
  /** Marks many, with the one that was pressed first if any. */
  onEdit: (stickerId?: string) => void;
  onAdd: (files: File[]) => void;
  onFind: () => void;
  onNewPack: () => void;
  onPack: (packId: string) => void;
  openMenu: OpenMenu;
};

function MyStickers({ library, adding, onEdit, onAdd, onFind, onNewPack, onPack, openMenu }: MyStickersProps) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const isPhone = useUIStore((s) => s.singleConversation);
  const { orderPacks, addToPack, remove } = useStickerStore.getState();
  const { stickers, packs, limits } = library;

  async function handleDelete(id: string) {
    if (await confirm({ message: t("stickerDeleteConfirm", { count: 1 }), confirmLabel: t("common:delete"), danger: true })) await remove([id]);
  }

  function handleSticker(e: React.MouseEvent, { id }: Sticker) {
    openMenu(e, [
      { label: t("stickerSelect"), onClick: () => onEdit(id) },
      ...packs.filter((p) => !p.sticker_ids.includes(id)).map((p, i) => ({
        label: t("stickerAddTo", { pack: p.name }), separator: i === 0, onClick: () => void addToPack(p.id, [id]),
      })),
      { label: t("common:delete"), danger: true, separator: true, onClick: () => void handleDelete(id) },
    ]);
  }

  return (
    <>
      <div className="sticker-actions">
        {canFindStickers() && <button type="button" className="sticker-action" onClick={onFind}><FindIcon />{t("stickerFind")}</button>}
        <AddPictures disabled={stickers.length + adding >= limits.max_per_user} onAdd={onAdd} openMenu={openMenu} />
      </div>
      <h3 className="sticker-heading">{t("stickerPacks")}</h3>
      <div className="sticker-packs">
        <Sortable ids={packs.map((p) => p.id)} onOrder={(next) => void orderPacks(next)}>
          {packs.map((pack) => (
            <SortableItem key={pack.id} id={pack.id}>
              <button type="button" className="sticker-pack" aria-label={pack.name} title={pack.name} onClick={() => onPack(pack.id)}>
                <span className="sticker-pack-cover"><PackIcon pack={pack} cover={findSticker(library, pack.sticker_ids[0])} /></span>
                <span className="sticker-pack-name" lang="" dir="auto">{pack.name}</span>
              </button>
            </SortableItem>
          ))}
        </Sortable>
        {packs.length < limits.max_packs && (
          <button type="button" className="sticker-pack" onClick={onNewPack}>
            <span className="sticker-pack-cover" data-new><PlusIcon /></span>
            <span className="sticker-pack-name">{t("stickerNewPack")}</span>
          </button>
        )}
      </div>
      <div className="sticker-tools">
        <span>{t("stickerCount", { count: stickers.length, max: limits.max_per_user })}</span>
        {stickers.length > 0 && <button type="button" className="sticker-pack-edit" onClick={() => onEdit()}>{t("stickerEditPack")}</button>}
      </div>
      <p className="sticker-hint">{t(stickers.length === 0 ? "stickersEmpty" : isPhone ? "stickerSavedHintPhone" : "stickerSavedHint")}</p>
      <div className="sticker-grid">
        {Array.from({ length: adding }, (_, i) => <span key={i} className="sticker-cell"><LoadingIndicator decorative={i > 0} /></span>)}
        <Growing items={stickers}>
          {(sticker, index) => (
            <StickerTile key={sticker.id} sticker={sticker} label={t("stickerNumber", { number: index + 1 })} onPress={(e) => handleSticker(e, sticker)} />
          )}
        </Growing>
      </div>
    </>
  );
}

export default MyStickers;
