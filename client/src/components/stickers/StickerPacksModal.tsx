/** StickerPacksModal — the user makes and edits their own packs: names, pictures, order. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { useFileDrop } from "../../hooks/useFileDrop";
import { useConfirmStore } from "../../stores/confirmStore";
import { useStickerStore } from "../../stores/stickerStore";
import { useUIStore } from "../../stores/uiStore";
import type { Sticker, StickerLibrary, StickerPack } from "../../types";
import ContextMenu from "../shared/ContextMenu";
import LoadingIndicator from "../shared/LoadingIndicator";
import PhoneActionSheet from "../shared/PhoneActionSheet";
import PackNameForm, { MAX_PACK_NAME } from "./PackNameForm";
import { Sortable, SortableItem } from "./Sortable";
import { PackIcon } from "./StickerPicker";
import StickerCutter from "./StickerCutter";
import StickerPicture from "./StickerPicture";
import StickerSheet from "./StickerSheet";
import { useAddStickers } from "./useAddStickers";
import "./stickers.css";

type StickerPacksModalProps = {
  /** Null opens it on a new pack. */
  packId: string | null;
  onClose: () => void;
};

function StickerPacksModal({ packId, onClose }: StickerPacksModalProps) {
  const { t } = useTranslation("chat");
  const library = useStickerStore((s) => s.library);
  const load = useStickerStore((s) => s.load);
  const orderPacks = useStickerStore((s) => s.orderPacks);
  const [selected, setSelected] = useState(packId);
  const { add, adding, cutting, addCut, stopCutting } = useAddStickers(library?.limits);
  const { menuState, openMenu, closeMenu } = useContextMenu();
  const isPhone = useUIStore((s) => s.singleConversation);
  useEffect(() => load(), [load]);

  const pack = library?.packs.find((p) => p.id === selected);
  const { isDragging, dragHandlers } = useFileDrop((files) => { if (pack && !cutting) void add(pack.id, files); });

  useEffect(() => {
    if (!pack || cutting) return;
    const handlePaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      void add(pack.id, files);
    };
    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
  });

  // Escape and Back belong to whatever is open on top. Kept the same function between renders: the dialog listens anew
  // for each one, and would then hear Escape after the confirmation that it closed.
  const isMenuOpen = menuState.isOpen;
  const handleClose = useCallback(() => {
    if (useConfirmStore.getState().options || isMenuOpen) return;
    if (cutting) stopCutting();
    else onClose();
  }, [isMenuOpen, cutting, stopCutting, onClose]);

  // React hands events of the dialog, a portal, to the chat it was opened from, which would take the files for a message.
  // Caught around all of it: a drop beside the grid, or on the cutting screen, must not end up there either.
  const keepDrag = (handler: (e: React.DragEvent) => void) => (e: React.DragEvent) => { e.stopPropagation(); handler(e); };

  return (
    <div className="sticker-drop-area" onDragEnter={keepDrag(dragHandlers.onDragEnter)} onDragOver={keepDrag(dragHandlers.onDragOver)}
      onDragLeave={keepDrag(dragHandlers.onDragLeave)} onDrop={keepDrag(dragHandlers.onDrop)}>
    <StickerSheet onClose={handleClose} title={t("stickerPacks")}>
      <div className="sticker-editor" data-drop={(pack && isDragging) || undefined}>
        {!library ? <LoadingIndicator /> : <>
          <div className="sticker-tabs">
            <div className="sticker-tab-row">
              <Sortable ids={library.packs.map((p) => p.id)} onOrder={(ids) => void orderPacks(ids)}>
                {library.packs.map((p) => (
                  <SortableItem key={p.id} id={p.id}>
                    <button type="button" className="sticker-tab" aria-pressed={p.id === pack?.id} aria-label={p.name} title={p.name}
                      onClick={() => setSelected(p.id)}>
                      <PackIcon pack={p} />
                    </button>
                  </SortableItem>
                ))}
              </Sortable>
            </div>
            <button type="button" className="sticker-tab" aria-pressed={!pack} aria-label={t("stickerNewPack")}
              title={t("stickerNewPack")} onClick={() => setSelected(null)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
          </div>
          {pack
            ? <PackEditor key={pack.id} pack={pack} library={library} adding={adding[pack.id] ?? 0}
              onAdd={(files) => void add(pack.id, files)} openMenu={openMenu} />
            : <PackNameForm autoFocus onCreated={(created) => setSelected(created.id)} />}
        </>}
      </div>
    </StickerSheet>
      {isPhone && menuState.isOpen
        ? <PhoneActionSheet title={t("sticker")} items={menuState.items} onClose={closeMenu} />
        : <ContextMenu state={menuState} onClose={closeMenu} />}
      {cutting && library && (
        <StickerCutter key={cutting.url} url={cutting.url} size={cutting.picture} limits={library.limits}
          onCancel={stopCutting} onCut={(cut) => void addCut(cut)} />
      )}
    </div>
  );
}

function PackEditor({ pack, library, adding, onAdd, openMenu }: {
  pack: StickerPack;
  library: StickerLibrary;
  adding: number;
  onAdd: (files: File[]) => void;
  openMenu: (e: React.MouseEvent, items: ContextMenuItem[]) => void;
}) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const { renamePack, deletePack, orderStickers, moveSticker, removeSticker } = useStickerStore.getState();
  const [name, setName] = useState(pack.name);
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const isPhone = useUIStore((s) => s.singleConversation);
  const ids = pack.stickers.map((s) => s.id);
  const max = library.limits.max_per_pack;

  async function saveName() {
    const next = name.trim();
    if (next && next !== pack.name) await renamePack(pack.id, next);
    else setName(pack.name);
  }

  async function handleDeletePack() {
    if (await confirm({ message: t("stickerDeletePackConfirm", { pack: pack.name }), confirmLabel: t("stickerDeletePack"), danger: true })) {
      await deletePack(pack.id);
    }
  }

  async function handleDelete(sticker: Sticker) {
    if (await confirm({ message: t("stickerDeleteConfirm"), confirmLabel: t("common:delete"), danger: true })) {
      await removeSticker(pack.id, sticker.id);
    }
  }

  function handlePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    onAdd(files);
  }

  function moveBy(sticker: Sticker, step: number) {
    const at = ids.indexOf(sticker.id);
    const next = ids.filter((id) => id !== sticker.id);
    next.splice(at + step, 0, sticker.id);
    void orderStickers(pack.id, next);
  }

  function handleSticker(e: React.MouseEvent, sticker: Sticker, index: number) {
    const others = library.packs.filter((p) => p.id !== pack.id);
    openMenu(e, [
      ...(index > 0 ? [{ label: t("stickerMoveEarlier"), onClick: () => moveBy(sticker, -1) }] : []),
      ...(index < ids.length - 1 ? [{ label: t("stickerMoveLater"), onClick: () => moveBy(sticker, 1) }] : []),
      ...others.map((p, i) => ({
        label: t("stickerMoveTo", { pack: p.name }), separator: i === 0 && ids.length > 1,
        onClick: () => void moveSticker(pack.id, sticker.id, p.id),
      })),
      { label: t("common:delete"), danger: true, separator: true, onClick: () => void handleDelete(sticker) },
    ]);
  }

  return (
    <>
      <input className="settings-input sticker-rename" value={name} maxLength={MAX_PACK_NAME} aria-label={t("stickerPackName")}
        onChange={(e) => setName(e.target.value)} onBlur={() => void saveName()}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      <p className="sticker-hint">{t(isPhone ? "stickerAddHintPhone" : "stickerAddHint")}</p>
      <div className="sticker-grid">
        <button type="button" className="sticker-cell sticker-add" aria-label={t("stickerAddPictures")} title={t("stickerAddPictures")}
          disabled={ids.length + adding >= max} onClick={(e) => {
            if (!isPhone) return input.current?.click();
            openMenu(e, [
              { label: t("attachGallery"), onClick: () => input.current?.click() },
              { label: t("attachCamera"), onClick: () => camera.current?.click() },
            ]);
          }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <Sortable ids={ids} onOrder={(next) => void orderStickers(pack.id, next)}>
          {pack.stickers.map((sticker, index) => (
            <SortableItem key={sticker.id} id={sticker.id}>
              <button type="button" className="sticker-cell" aria-label={t("stickerNumber", { number: index + 1 })} aria-haspopup="menu"
                onClick={(e) => handleSticker(e, sticker, index)} onContextMenu={(e) => handleSticker(e, sticker, index)}>
                <StickerPicture sticker={sticker} label="" />
              </button>
            </SortableItem>
          ))}
        </Sortable>
        {Array.from({ length: adding }, (_, i) => <span key={i} className="sticker-cell"><LoadingIndicator decorative={i > 0} /></span>)}
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden aria-label={t("stickerAddPictures")} onChange={handlePicked} />
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label={t("attachCamera")} onChange={handlePicked} />
      <div className="sticker-editor-footer">
        <span>{t("stickerCount", { count: ids.length, max })}</span>
        <button type="button" className="settings-btn settings-btn-danger" onClick={() => void handleDeletePack()}>{t("stickerDeletePack")}</button>
      </div>
    </>
  );
}

export default StickerPacksModal;
