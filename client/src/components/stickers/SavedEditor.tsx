/** SavedEditor — everything saved, only to mark: what is done with the marked ones is in the window's head. */

import { useTranslation } from "react-i18next";
import type { StickerLibrary } from "../../types";
import Growing from "./Growing";
import { toggled } from "./marks";
import StickerTile from "./StickerTile";

type SavedEditorProps = { library: StickerLibrary; marked: ReadonlySet<string>; onMark: (marked: ReadonlySet<string>) => void };

function SavedEditor({ library: { stickers }, marked, onMark }: SavedEditorProps) {
  const { t } = useTranslation("chat");
  const isAll = stickers.length > 0 && stickers.every((s) => marked.has(s.id));
  return (
    <>
      <div className="sticker-tools">
        <h3 className="sticker-heading">{t("stickersSaved")}</h3>
        {stickers.length > 0 && (
          <button type="button" className="sticker-pack-edit" onClick={() => onMark(new Set(isAll ? [] : stickers.map((s) => s.id)))}>
            {t(isAll ? "stickerImportClear" : "stickerImportMarkAll")}
          </button>
        )}
      </div>
      {stickers.length === 0 && <p className="sticker-hint">{t("stickersEmpty")}</p>}
      <div className="sticker-grid">
        <Growing items={stickers}>
          {(sticker, index) => (
            <StickerTile key={sticker.id} sticker={sticker} label={t("stickerNumber", { number: index + 1 })} isMarked={marked.has(sticker.id)}
              onPress={() => onMark(toggled(marked, sticker.id))} />
          )}
        </Growing>
      </div>
    </>
  );
}

export default SavedEditor;
