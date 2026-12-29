/** StickerEditor — the stickers of one place, all the saved ones or a pack's: adding, marking, grouping, deleting. */

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import type { ContextMenuItem } from "../../hooks/useContextMenu";
import { stickersOf, useStickerStore } from "../../stores/stickerStore";
import { useUIStore } from "../../stores/uiStore";
import type { Sticker, StickerLibrary, StickerPack } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import Growing from "./Growing";
import PackNameForm, { MAX_PACK_NAME } from "./PackNameForm";
import { Sortable, SortableItem } from "./Sortable";
import { PlusIcon } from "./StickerIcons";
import StickerPicture from "./StickerPicture";
import { SAVED } from "./stickerPlaces";

type StickerEditorProps = {
  library: StickerLibrary;
  /** Undefined for everything saved. */
  pack: StickerPack | undefined;
  /** Pictures on their way here. */
  adding: number;
  /** Null: a press opens a sticker's menu. Else it marks the sticker. */
  marked: ReadonlySet<string> | null;
  onMark: (marked: ReadonlySet<string> | null) => void;
  onAdd: (files: File[]) => void;
  onShow: (place: string) => void;
  openMenu: (e: React.MouseEvent, items: ContextMenuItem[]) => void;
};

function StickerEditor({ library, pack, adding, marked, onMark, onAdd, onShow, openMenu }: StickerEditorProps) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const { deletePack, orderStickers, addToPack, takeFromPack, remove } = useStickerStore.getState();
  const [isNaming, setIsNaming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const isPhone = useUIStore((s) => s.singleConversation);
  const stickers = pack ? stickersOf(library, pack.sticker_ids) : library.stickers;
  const ids = stickers.map((s) => s.id);
  // In the order shown, and without what went meanwhile.
  const chosen = marked ? ids.filter((id) => marked.has(id)) : [];
  const others = library.packs.filter((p) => p.id !== pack?.id);

  async function handleDeletePack() {
    if (pack && await confirm({ message: t("stickerDeletePackConfirm", { pack: pack.name }), confirmLabel: t("stickerDeletePack"), danger: true })) {
      if (await deletePack(pack.id)) onShow(SAVED);
    }
  }

  async function handleDelete(gone: string[]) {
    if (await confirm({ message: t("stickerDeleteConfirm", { count: gone.length }), confirmLabel: t("common:delete"), danger: true })) {
      if (await remove(gone)) onMark(null);
    }
  }

  async function handleTakeOut(from: StickerPack) {
    if (await takeFromPack(from.id, chosen)) onMark(null);
  }

  async function handleGroup(packId: string) {
    if (await addToPack(packId, chosen)) onShow(packId);
  }

  function handlePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    onAdd(files);
  }

  function moveBy(from: StickerPack, id: string, step: number) {
    const next = ids.filter((other) => other !== id);
    next.splice(ids.indexOf(id) + step, 0, id);
    void orderStickers(from.id, next);
  }

  function handleSticker(e: React.MouseEvent, { id }: Sticker, index: number) {
    if (marked) {
      e.preventDefault();
      const next = new Set(marked);
      if (!next.delete(id)) next.add(id);
      return onMark(next);
    }
    openMenu(e, [
      { label: t("stickerSelect"), onClick: () => onMark(new Set([id])) },
      ...(pack && index > 0 ? [{ label: t("stickerMoveEarlier"), onClick: () => moveBy(pack, id, -1) }] : []),
      ...(pack && index < ids.length - 1 ? [{ label: t("stickerMoveLater"), onClick: () => moveBy(pack, id, 1) }] : []),
      ...others.filter((p) => !p.sticker_ids.includes(id)).map((p, i) => ({
        label: t("stickerAddTo", { pack: p.name }), separator: i === 0, onClick: () => void addToPack(p.id, [id]),
      })),
      ...(pack ? [{ label: t("stickerTakeOut"), separator: true, onClick: () => void takeFromPack(pack.id, [id]) }] : []),
      { label: t("common:delete"), danger: true, separator: true, onClick: () => void handleDelete([id]) },
    ]);
  }

  const cell = (sticker: Sticker, index: number) => (
    <button type="button" className="sticker-cell" aria-label={t("stickerNumber", { number: index + 1 })}
      aria-haspopup={marked ? undefined : "menu"} aria-pressed={marked ? marked.has(sticker.id) : undefined}
      onClick={(e) => handleSticker(e, sticker, index)} onContextMenu={(e) => handleSticker(e, sticker, index)}>
      <StickerPicture sticker={sticker} label="" />
      {marked?.has(sticker.id) && <svg className="sticker-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>}
    </button>
  );

  return (
    <>
      {pack && <PackName pack={pack} />}
      <p className="sticker-hint">{t(!pack ? "stickerSavedHint" : isPhone ? "stickerAddHintPhone" : "stickerAddHint")}</p>
      <div className="sticker-tools">
        <span>{pack ? t("stickerPackCount", { count: ids.length }) : t("stickerCount", { count: ids.length, max: library.limits.max_per_user })}</span>
        <span>
          {pack && !marked && (
            <button type="button" className="sticker-pack-edit" data-danger onClick={() => void handleDeletePack()}>{t("stickerDeletePack")}</button>
          )}
          {ids.length > 0 && (
            <button type="button" className="sticker-pack-edit" onClick={() => { setIsNaming(false); onMark(marked ? null : new Set()); }}>
              {t(marked ? "stickerSelectDone" : "stickerSelect")}
            </button>
          )}
        </span>
      </div>
      <div className="sticker-grid">
        {!marked && (
          <button type="button" className="sticker-cell sticker-add" aria-label={t("stickerAddPictures")} title={t("stickerAddPictures")}
            disabled={library.stickers.length + adding >= library.limits.max_per_user} onClick={(e) => {
              if (!isPhone) return input.current?.click();
              openMenu(e, [
                { label: t("attachGallery"), onClick: () => input.current?.click() },
                { label: t("attachCamera"), onClick: () => camera.current?.click() },
              ]);
            }}>
            <PlusIcon />
          </button>
        )}
        {Array.from({ length: adding }, (_, i) => <span key={i} className="sticker-cell"><LoadingIndicator decorative={i > 0} /></span>)}
        {pack ? (
          <Sortable ids={ids} onOrder={(next) => void orderStickers(pack.id, next)}>
            <Growing items={stickers}>
              {(sticker, index) => <SortableItem key={sticker.id} id={sticker.id} disabled={!!marked}>{cell(sticker, index)}</SortableItem>}
            </Growing>
          </Sortable>
        ) : (
          <Growing items={stickers}>
            {(sticker, index) => <div key={sticker.id}>{cell(sticker, index)}</div>}
          </Growing>
        )}
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden aria-label={t("stickerAddPictures")} onChange={handlePicked} />
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label={t("attachCamera")} onChange={handlePicked} />
      {marked && (
        <div className="sticker-bar">
          <p role="status">{t("stickerImportMarked", { count: chosen.length })}</p>
          <button type="button" className="sticker-pack-edit" onClick={() => onMark(new Set(chosen.length < ids.length ? ids : []))}>
            {t(chosen.length < ids.length ? "stickerImportMarkAll" : "stickerImportClear")}
          </button>
          {isNaming ? <PackNameForm autoFocus onCreated={(created) => void handleGroup(created.id)} /> : (
            <div className="sticker-bar-actions">
              <button type="button" className="settings-btn" disabled={chosen.length === 0} aria-haspopup="menu" onClick={(e) => openMenu(e, [
                ...others.map((p) => ({ label: p.name, onClick: () => void handleGroup(p.id) })),
                ...(library.packs.length < library.limits.max_packs
                  ? [{ label: t("stickerNewPack"), separator: others.length > 0, onClick: () => setIsNaming(true) }] : []),
              ])}>{t("stickerGroup")}</button>
              {pack && (
                <button type="button" className="settings-btn settings-btn-secondary" disabled={chosen.length === 0} onClick={() => void handleTakeOut(pack)}>
                  {t("stickerTakeOut")}
                </button>
              )}
              <button type="button" className="settings-btn settings-btn-danger" disabled={chosen.length === 0} onClick={() => void handleDelete(chosen)}>
                {t("common:delete")}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function PackName({ pack }: { pack: StickerPack }) {
  const { t } = useTranslation("chat");
  const renamePack = useStickerStore((s) => s.renamePack);
  const [name, setName] = useState(pack.name);

  async function saveName() {
    const next = name.trim();
    if (next && next !== pack.name) await renamePack(pack.id, next);
    else setName(pack.name);
  }

  return (
    <input className="settings-input sticker-rename" value={name} maxLength={MAX_PACK_NAME} aria-label={t("stickerPackName")}
      onChange={(e) => setName(e.target.value)} onBlur={() => void saveName()}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  );
}

export default StickerEditor;
