/** StickersModal — everything the user saved, and the packs that group it: adding, grouping, ordering, deleting. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useContextMenu } from "../../hooks/useContextMenu";
import { useFileDrop } from "../../hooks/useFileDrop";
import { canFindStickers } from "../../native/stickerFinder";
import { useConfirmStore } from "../../stores/confirmStore";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import { useUIStore } from "../../stores/uiStore";
import ContextMenu from "../shared/ContextMenu";
import LoadingIndicator from "../shared/LoadingIndicator";
import PhoneActionSheet from "../shared/PhoneActionSheet";
import PackNameForm from "./PackNameForm";
import { Sortable, SortableItem } from "./Sortable";
import StickerCutter from "./StickerCutter";
import StickerEditor from "./StickerEditor";
import { PackIcon, PlusIcon, SavedIcon } from "./StickerIcons";
import StickerImport from "./StickerImport";
import { NEW_PACK, SAVED } from "./stickerPlaces";
import StickerSheet from "./StickerSheet";
import { useAddStickers } from "./useAddStickers";
import "./stickers.css";

type StickersModalProps = {
  /** SAVED, NEW_PACK or a pack's id. */
  place: string;
  onClose: () => void;
};

function StickersModal({ place: opened, onClose }: StickersModalProps) {
  const { t } = useTranslation("chat");
  const library = useStickerStore((s) => s.library);
  const load = useStickerStore((s) => s.load);
  const orderPacks = useStickerStore((s) => s.orderPacks);
  const [picked, setPicked] = useState(opened);
  /** The stickers marked to group or delete together; null while a press opens a sticker's menu instead. */
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  /** Set while the import screen is open: dropped and pasted files are its. */
  const importFiles = useRef<((files: File[]) => void) | null>(null);
  const setImportFiles = useCallback((take: ((files: File[]) => void) | null) => { importFiles.current = take; }, []);
  const { add, adding, cutting, addCut, stopCutting } = useAddStickers(library?.limits);
  const { menuState, openMenu, closeMenu } = useContextMenu();
  const isPhone = useUIStore((s) => s.singleConversation);
  useEffect(() => load(), [load]);

  const pack = library?.packs.find((p) => p.id === picked);
  // A pack deleted meanwhile, here or on another device, leaves what was in it.
  const place = pack ? pack.id : picked === NEW_PACK ? NEW_PACK : SAVED;
  function show(next: string) {
    setPicked(next);
    setMarked(null);
  }
  function takeFiles(files: File[]) {
    if (importFiles.current) importFiles.current(files);
    else if (place !== NEW_PACK && !cutting) void add(pack?.id ?? null, files);
  }
  const takesFiles = place !== NEW_PACK || isImporting;
  const { isDragging, dragHandlers } = useFileDrop(takeFiles);

  useEffect(() => {
    if (!takesFiles || cutting) return;
    const handlePaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      takeFiles(files);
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
    else if (isImporting) setIsImporting(false);
    else if (marked) setMarked(null);
    else onClose();
  }, [isMenuOpen, cutting, stopCutting, isImporting, marked, onClose]);

  // React hands events of the dialog, a portal, to the chat it was opened from, which would take the files for a message.
  // Caught around all of it: a drop beside the grid, or on the cutting screen, must not end up there either.
  const keepDrag = (handler: (e: React.DragEvent) => void) => (e: React.DragEvent) => { e.stopPropagation(); handler(e); };

  return (
    <div className="sticker-drop-area" onDragEnter={keepDrag(dragHandlers.onDragEnter)} onDragOver={keepDrag(dragHandlers.onDragOver)}
      onDragLeave={keepDrag(dragHandlers.onDragLeave)} onDrop={keepDrag(dragHandlers.onDrop)}>
    <StickerSheet onClose={handleClose} title={t(isImporting ? "stickerImport" : "stickersMine")}>
      <div className="sticker-editor" data-drop={(takesFiles && isDragging) || undefined}>
        {!library ? <LoadingIndicator /> : <>
          <div className="sticker-tabs">
            <div className="sticker-tab-row">
              <button type="button" className="sticker-tab" aria-pressed={place === SAVED} aria-label={t("stickersSaved")} title={t("stickersSaved")}
                onClick={() => show(SAVED)}>
                <SavedIcon />
              </button>
              <Sortable ids={library.packs.map((p) => p.id)} onOrder={(ids) => void orderPacks(ids)}>
                {library.packs.map((p) => (
                  <SortableItem key={p.id} id={p.id}>
                    <button type="button" className="sticker-tab" aria-pressed={p.id === place} aria-label={p.name} title={p.name}
                      onClick={() => show(p.id)}>
                      <PackIcon pack={p} cover={findSticker(library, p.sticker_ids[0])} />
                    </button>
                  </SortableItem>
                ))}
              </Sortable>
            </div>
            <button type="button" className="sticker-tab" aria-pressed={place === NEW_PACK} aria-label={t("stickerNewPack")}
              title={t("stickerNewPack")} onClick={() => { show(NEW_PACK); setIsImporting(false); }}>
              <PlusIcon />
            </button>
          </div>
          {!isImporting && !marked && place !== NEW_PACK && (
            <button type="button" className="sticker-import-open" onClick={() => setIsImporting(true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>
              {t(canFindStickers() ? "stickerFind" : "stickerImportMany")}
            </button>
          )}
          {isImporting
            ? <StickerImport library={library} pack={pack} takeFiles={setImportFiles} />
            : place === NEW_PACK
            ? <>
              <PackNameForm autoFocus={!isPhone} onCreated={(created) => show(created.id)} />
              <p className="sticker-hint">{t("stickerPackHint")}</p>
            </>
            : <StickerEditor key={place} library={library} pack={pack} adding={adding[place] ?? 0} marked={marked} onMark={setMarked}
              onAdd={(files) => void add(pack?.id ?? null, files)} onShow={show} openMenu={openMenu} />}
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

export default StickersModal;
