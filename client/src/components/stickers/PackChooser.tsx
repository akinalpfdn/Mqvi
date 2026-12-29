/** PackChooser — picks what goes into a pack: saved stickers that are not in it yet, or new pictures. */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStickerStore } from "../../stores/stickerStore";
import type { StickerLibrary, StickerPack } from "../../types";
import AddPictures from "./AddPictures";
import Growing from "./Growing";
import MarkBar from "./MarkBar";
import { toggled } from "./marks";
import StickerTile from "./StickerTile";
import type { OpenMenu } from "./StickersModal";

type PackChooserProps = {
  library: StickerLibrary;
  pack: StickerPack;
  onAdd: (files: File[]) => void;
  onDone: () => void;
  openMenu: OpenMenu;
};

function PackChooser({ library, pack, onAdd, onDone, openMenu }: PackChooserProps) {
  const { t } = useTranslation("chat");
  const addToPack = useStickerStore((s) => s.addToPack);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [isBusy, setIsBusy] = useState(false);
  const inPack = new Set(pack.sticker_ids);
  const stickers = library.stickers.filter((s) => !inPack.has(s.id));
  const ids = stickers.map((s) => s.id);
  const chosen = ids.filter((id) => marked.has(id));

  async function handleAdd() {
    if (isBusy) return;
    setIsBusy(true);
    const isIn = await addToPack(pack.id, chosen);
    setIsBusy(false);
    if (isIn) onDone();
  }

  return (
    <>
      <div className="sticker-actions">
        <AddPictures disabled={library.stickers.length >= library.limits.max_per_user} onAdd={onAdd} openMenu={openMenu} />
      </div>
      <h3 className="sticker-heading">{t("stickersSaved")}</h3>
      <p className="sticker-hint">{t(library.stickers.length === 0 ? "stickerChooseNone" : ids.length === 0 ? "stickerChooseAllIn" : "stickerChooseHint")}</p>
      <div className="sticker-grid">
        <Growing items={stickers}>
          {(sticker, index) => (
            <StickerTile key={sticker.id} sticker={sticker} label={t("stickerNumber", { number: index + 1 })} isMarked={marked.has(sticker.id)}
              onPress={() => setMarked(toggled(marked, sticker.id))} />
          )}
        </Growing>
      </div>
      {ids.length > 0 && (
        <MarkBar ids={ids} chosen={chosen} onMark={setMarked}>
          <button type="button" className="settings-btn" disabled={chosen.length === 0 || isBusy} onClick={() => void handleAdd()}>{t("stickerCutAdd")}</button>
        </MarkBar>
      )}
    </>
  );
}

export default PackChooser;
