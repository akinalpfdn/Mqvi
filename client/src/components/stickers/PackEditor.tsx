/** PackEditor — one pack and nothing else: its name, its stickers and their order. What leaves it stays saved. */

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { stickersOf, useStickerStore } from "../../stores/stickerStore";
import { useUIStore } from "../../stores/uiStore";
import type { Sticker, StickerLibrary, StickerPack } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import Growing from "./Growing";
import MarkBar from "./MarkBar";
import { toggled } from "./marks";
import { MAX_PACK_NAME } from "./PackNameForm";
import { Sortable, SortableItem } from "./Sortable";
import { PlusIcon } from "./StickerIcons";
import StickerTile from "./StickerTile";
import type { OpenMenu } from "./StickersModal";

type PackEditorProps = {
  library: StickerLibrary;
  pack: StickerPack;
  /** Pictures on their way here. */
  adding: number;
  /** Null: a press opens a sticker's menu. */
  marked: ReadonlySet<string> | null;
  onMark: (marked: ReadonlySet<string> | null) => void;
  isRenaming: boolean;
  onRenamed: () => void;
  onChoose: () => void;
  openMenu: OpenMenu;
};

function PackEditor({ library, pack, adding, marked, onMark, isRenaming, onRenamed, onChoose, openMenu }: PackEditorProps) {
  const { t } = useTranslation("chat");
  const isPhone = useUIStore((s) => s.singleConversation);
  const { orderStickers, takeFromPack } = useStickerStore.getState();
  const stickers = stickersOf(library, pack.sticker_ids);
  const ids = stickers.map((s) => s.id);
  const chosen = marked ? ids.filter((id) => marked.has(id)) : [];

  function moveBy(id: string, step: number) {
    const next = ids.filter((other) => other !== id);
    next.splice(ids.indexOf(id) + step, 0, id);
    void orderStickers(pack.id, next);
  }

  async function handleTakeOut() {
    if (await takeFromPack(pack.id, chosen)) onMark(null);
  }

  function handleSticker(e: React.MouseEvent, { id }: Sticker, index: number) {
    if (marked) return onMark(toggled(marked, id));
    openMenu(e, [
      { label: t("stickerSelect"), onClick: () => onMark(new Set([id])) },
      ...(index > 0 ? [{ label: t("stickerMoveEarlier"), onClick: () => moveBy(id, -1) }] : []),
      ...(index < ids.length - 1 ? [{ label: t("stickerMoveLater"), onClick: () => moveBy(id, 1) }] : []),
      { label: t("stickerTakeOut"), separator: true, onClick: () => void takeFromPack(pack.id, [id]) },
    ]);
  }

  return (
    <>
      {isRenaming && <PackName pack={pack} onDone={onRenamed} />}
      <div className="sticker-tools">
        <span>{t("stickerPackCount", { count: ids.length })}</span>
        {ids.length > 0 && (
          <button type="button" className="sticker-pack-edit" onClick={() => onMark(marked ? null : new Set())}>
            {t(marked ? "stickerSelectDone" : "stickerSelect")}
          </button>
        )}
      </div>
      {!marked && <p className="sticker-hint">{t(ids.length === 0 ? "stickerPackEmpty" : isPhone ? "stickerAddHintPhone" : "stickerAddHint")}</p>}
      <div className="sticker-grid">
        {!marked && (
          <button type="button" className="sticker-cell sticker-add" aria-label={t("stickerAdd")} title={t("stickerAdd")} onClick={onChoose}>
            <PlusIcon />
          </button>
        )}
        {Array.from({ length: adding }, (_, i) => <span key={i} className="sticker-cell"><LoadingIndicator decorative={i > 0} /></span>)}
        <Sortable ids={ids} onOrder={(next) => void orderStickers(pack.id, next)}>
          <Growing items={stickers}>
            {(sticker, index) => (
              <SortableItem key={sticker.id} id={sticker.id} disabled={!!marked}>
                <StickerTile sticker={sticker} label={t("stickerNumber", { number: index + 1 })} isMarked={marked?.has(sticker.id)}
                  onPress={(e) => handleSticker(e, sticker, index)} />
              </SortableItem>
            )}
          </Growing>
        </Sortable>
      </div>
      {marked && (
        <MarkBar ids={ids} chosen={chosen} onMark={onMark}>
          <button type="button" className="settings-btn" disabled={chosen.length === 0} onClick={() => void handleTakeOut()}>{t("stickerTakeOut")}</button>
        </MarkBar>
      )}
    </>
  );
}

function PackName({ pack, onDone }: { pack: StickerPack; onDone: () => void }) {
  const { t } = useTranslation("chat");
  const renamePack = useStickerStore((s) => s.renamePack);
  const [name, setName] = useState(pack.name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  async function handleLeave() {
    const next = name.trim();
    if (next && next !== pack.name) await renamePack(pack.id, next);
    onDone();
  }

  return (
    <input ref={input} className="settings-input sticker-rename" value={name} maxLength={MAX_PACK_NAME} aria-label={t("stickerPackName")}
      onChange={(e) => setName(e.target.value)} onBlur={() => void handleLeave()}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  );
}

export default PackEditor;
