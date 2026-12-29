/** StickersModal — the window for the user's stickers. Each task is a screen of its own, and Back leads to the one before. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { useFileDrop } from "../../hooks/useFileDrop";
import { useConfirmStore } from "../../stores/confirmStore";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import type { StickerLibrary, StickerPack } from "../../types";
import ContextMenu from "../shared/ContextMenu";
import LoadingIndicator from "../shared/LoadingIndicator";
import PhoneActionSheet from "../shared/PhoneActionSheet";
import MyStickers from "./MyStickers";
import PackChooser from "./PackChooser";
import PackEditor from "./PackEditor";
import PackNameForm from "./PackNameForm";
import SavedEditor from "./SavedEditor";
import StickerCutter from "./StickerCutter";
import { DeleteIcon, GroupIcon, MoreIcon } from "./StickerIcons";
import StickerImport from "./StickerImport";
import { EDIT_SAVED, SAVED } from "./stickerPlaces";
import StickerSheet from "./StickerSheet";
import { useAddStickers } from "./useAddStickers";
import "./stickers.css";

/** `title` heads the sheet that the menu is on a phone. */
export type OpenMenu = (e: React.MouseEvent, items: ContextMenuItem[], title?: string) => void;

type Screen =
  | { name: "mine" | "edit" }
  /** With stickers that go into it; without, the user chooses them next. */
  | { name: "new"; stickerIds?: string[] }
  | { name: "pack" | "choose"; packId: string }
  /** Without files: what lies on the phone. */
  | { name: "import"; files?: File[] };

const NONE: ReadonlySet<string> = new Set();
const MINE: Screen = { name: "mine" };
/** More files than this at once get the screen that shows them first, and how far adding them is. */
const MANY = 10;

const packOf = (screen: Screen, library: StickerLibrary | null): StickerPack | undefined =>
  "packId" in screen ? library?.packs.find((p) => p.id === screen.packId) : undefined;

type StickersModalProps = {
  /** SAVED, EDIT_SAVED, or the pack to edit. */
  place: string;
  onClose: () => void;
};

function StickersModal({ place, onClose }: StickersModalProps) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const library = useStickerStore((s) => s.library);
  const load = useStickerStore((s) => s.load);
  const { deletePack, addToPack, remove } = useStickerStore.getState();
  const [visited, setVisited] = useState<Screen[]>([place === SAVED ? MINE : place === EDIT_SAVED ? { name: "edit" } : { name: "pack", packId: place }]);
  const [isBackward, setIsBackward] = useState(false);
  /** The stickers marked to do something with together; null while a press opens a sticker's menu instead. */
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuTitle, setMenuTitle] = useState("");
  /** Set while the import screen is open: dropped and pasted files are its. */
  const importFiles = useRef<((files: File[]) => void) | null>(null);
  const setImportFiles = useCallback((take: ((files: File[]) => void) | null) => { importFiles.current = take; }, []);
  const { add, adding, cutting, addCut, stopCutting } = useAddStickers(library?.limits);
  const { menuState, openMenu: showMenu, openMenuAt, closeMenu } = useContextMenu();
  const isPhone = useUIStore((s) => s.singleConversation);
  useEffect(() => load(), [load]);

  // A pack deleted meanwhile, here or on another device, takes its screens with it.
  const open = visited.filter((s) => !("packId" in s) || !library || packOf(s, library));
  const screen = open.at(-1) ?? MINE;
  const pack = packOf(screen, library);
  const hasBack = open.length > 1;
  // In the order shown, and without what went meanwhile.
  const chosen = screen.name === "edit" && marked && library ? library.stickers.filter((s) => marked.has(s.id)).map((s) => s.id) : [];

  const show = useCallback((next: Screen[], backward = false) => {
    setVisited(next);
    setIsBackward(backward);
    setMarked(null);
    setIsRenaming(false);
  }, []);
  const goTo = (...next: Screen[]) => show([...open, ...next]);
  function handleEdit(stickerId?: string) {
    goTo({ name: "edit" });
    if (stickerId) setMarked(new Set([stickerId]));
  }
  const goBack = () => show(open.slice(0, -1), true);

  const openMenu: OpenMenu = (e, items, title = t("sticker")) => {
    setMenuTitle(title);
    showMenu(e, items);
  };

  const takesFiles = screen.name !== "new" && screen.name !== "edit" && !(screen.name === "import" && !screen.files);
  function takeFiles(files: File[]) {
    if (!takesFiles || cutting) return;
    if (screen.name === "import") return importFiles.current?.(files);
    if (screen.name === "mine" && files.length > MANY) return goTo({ name: "import", files });
    void add(pack?.id ?? null, files);
    if (screen.name === "choose") goBack();
  }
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

  // Escape and Back belong to whatever is open on top, and take one step. The dialog listens anew for each new function:
  // made on every render, one would still hear the Escape that closed the confirmation.
  const isMenuOpen = menuState.isOpen;
  const isCutting = !!cutting;
  const handleClose = useCallback(() => {
    if (useConfirmStore.getState().options || isMenuOpen) return;
    if (isCutting) stopCutting();
    else onClose();
  }, [isMenuOpen, isCutting, stopCutting, onClose]);
  const before = useRef<Screen[]>([]);
  useEffect(() => { before.current = open.slice(0, -1); });
  const handleStep = useCallback(() => {
    if (useConfirmStore.getState().options || isMenuOpen || isCutting) return handleClose();
    if (isRenaming) setIsRenaming(false);
    else if (marked) setMarked(null);
    else if (hasBack) show(before.current, true);
    else onClose();
  }, [isMenuOpen, isCutting, isRenaming, marked, hasBack, handleClose, show, onClose]);

  async function handleDeletePack({ id, name }: StickerPack) {
    if (await confirm({ message: t("stickerDeletePackConfirm", { pack: name }), confirmLabel: t("stickerDeletePack"), danger: true })) {
      await deletePack(id);
    }
  }

  async function handleDelete() {
    if (await confirm({ message: t("stickerDeleteConfirm", { count: chosen.length }), confirmLabel: t("common:delete"), danger: true })) {
      if (await remove(chosen)) setMarked(null);
    }
  }

  async function group(packId: string, name: string, stickerIds: string[]) {
    if (!await addToPack(packId, stickerIds)) return;
    setMarked(null);
    useToastStore.getState().addToast("success", t("stickersGrouped", { count: stickerIds.length, pack: name }));
  }

  function handleGroupMenu(e: React.MouseEvent<HTMLElement>, { packs, limits }: StickerLibrary) {
    setMenuTitle(t("stickerGroup"));
    openMenuAt(e, [
      ...packs.map((p) => ({ label: p.name, onClick: () => void group(p.id, p.name, chosen) })),
      ...(packs.length < limits.max_packs
        ? [{ label: t("stickerNewPack"), separator: packs.length > 0, onClick: () => goTo({ name: "new", stickerIds: chosen }) }] : []),
    ]);
  }

  async function handleCreated({ id, name }: StickerPack, stickerIds: string[] | undefined) {
    if (!stickerIds) return show([...open.slice(0, -1), { name: "pack", packId: id }, { name: "choose", packId: id }]);
    goBack();
    // Still marked if the new pack does not take them.
    setMarked(new Set(stickerIds));
    await group(id, name, stickerIds);
  }

  function handlePackMenu(e: React.MouseEvent<HTMLElement>, of: StickerPack) {
    setMenuTitle(of.name);
    openMenuAt(e, [
      { label: t("stickerRenamePack"), onClick: () => { setMarked(null); setIsRenaming(true); } },
      { label: t("stickerDeletePack"), danger: true, separator: true, onClick: () => void handleDeletePack(of) },
    ]);
  }

  const title = screen.name === "pack" && pack ? pack.name
    : screen.name === "choose" && pack ? t("stickerAddTo", { pack: pack.name })
    : screen.name === "new" ? t("stickerNewPack")
    : screen.name === "edit" ? chosen.length > 0 ? t("stickerImportMarked", { count: chosen.length }) : t("stickerEditPack")
    : screen.name === "import" ? t(screen.files ? "stickerAddPictures" : "stickerFind")
    : t("stickersMine");

  function content(held: StickerLibrary) {
    if (screen.name === "import") return <StickerImport library={held} files={screen.files} takeFiles={setImportFiles} />;
    if (screen.name === "new") {
      return <>
        <PackNameForm autoFocus={!isPhone} onCreated={(created) => void handleCreated(created, screen.stickerIds)} />
        <p className="sticker-hint">{t("stickerPackHint")}</p>
      </>;
    }
    if (screen.name === "edit") {
      return <SavedEditor library={held} marked={marked ?? NONE} onMark={(next) => setMarked(next.size > 0 ? next : null)} />;
    }
    if (pack && screen.name === "choose") {
      return <PackChooser library={held} pack={pack} onAdd={takeFiles} onDone={goBack} openMenu={openMenu} />;
    }
    if (pack) {
      return <PackEditor library={held} pack={pack} adding={adding[pack.id] ?? 0} marked={marked} onMark={setMarked} isRenaming={isRenaming}
        onRenamed={() => setIsRenaming(false)} onChoose={() => goTo({ name: "choose", packId: pack.id })} openMenu={openMenu} />;
    }
    return <MyStickers library={held} adding={adding[SAVED] ?? 0} onEdit={handleEdit} onAdd={takeFiles}
      onFind={() => goTo({ name: "import" })} onNewPack={() => goTo({ name: "new" })} onPack={(id) => goTo({ name: "pack", packId: id })} openMenu={openMenu} />;
  }

  // React hands events of the dialog, a portal, to the chat it was opened from, which would take the files for a message.
  // Caught around all of it: a drop beside the grid, or on the cutting screen, must not end up there either.
  const keepDrag = (handler: (e: React.DragEvent) => void) => (e: React.DragEvent) => { e.stopPropagation(); handler(e); };

  return (
    <div className="sticker-drop-area" onDragEnter={keepDrag(dragHandlers.onDragEnter)} onDragOver={keepDrag(dragHandlers.onDragOver)}
      onDragLeave={keepDrag(dragHandlers.onDragLeave)} onDrop={keepDrag(dragHandlers.onDrop)}>
      <StickerSheet title={title} onClose={handleClose} onStep={handleStep} onBack={hasBack ? goBack : undefined}
        actions={screen.name === "edit" && library ? <>
          <button type="button" className="sticker-head-btn" aria-label={t("stickerGroup")} title={t("stickerGroup")} aria-haspopup="menu"
            disabled={chosen.length === 0} onClick={(e) => handleGroupMenu(e, library)}>
            <GroupIcon />
          </button>
          <button type="button" className="sticker-head-btn" aria-label={t("common:delete")} title={t("common:delete")}
            disabled={chosen.length === 0} onClick={() => void handleDelete()}>
            <DeleteIcon />
          </button>
        </> : screen.name === "pack" && pack && (
          <button type="button" className="sticker-head-btn" data-dots aria-label={t("stickerPackOptions")} title={t("stickerPackOptions")} aria-haspopup="menu"
            onClick={(e) => handlePackMenu(e, pack)}>
            <MoreIcon />
          </button>
        )}>
        <div className="sticker-editor" data-drop={(takesFiles && isDragging) || undefined}>
          {library
            ? <ScreenFrame key={open.length + screen.name + (pack?.id ?? "")} isBackward={isBackward} isFirst={!hasBack && !isBackward}>{content(library)}</ScreenFrame>
            : <LoadingIndicator />}
        </div>
      </StickerSheet>
      {isPhone && menuState.isOpen
        ? <PhoneActionSheet title={menuTitle} items={menuState.items} onClose={closeMenu} />
        : <ContextMenu state={menuState} onClose={closeMenu} />}
      {cutting && library && (
        <StickerCutter key={cutting.url} url={cutting.url} size={cutting.picture} limits={library.limits}
          onCancel={stopCutting} onCut={(cut) => void addCut(cut)} />
      )}
    </div>
  );
}

/** Comes in from the side it was reached from, and starts at its top wherever the one before was scrolled to. */
function ScreenFrame({ isFirst, isBackward, children }: { isFirst: boolean; isBackward: boolean; children: React.ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = frame.current?.closest(".modal-body, .mobile-bottom-sheet");
    if (scroller) scroller.scrollTop = 0;
  }, []);
  return <div ref={frame} className="sticker-screen" data-enter={isFirst ? undefined : isBackward ? "back" : "forward"}>{children}</div>;
}

export default StickersModal;
