/** StickerCard — a sticker from a message, large, with the choice of pack to save it to. */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StickerSource } from "../../api/stickers";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import type { MessageSticker } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import PackNameForm from "./PackNameForm";
import { PackIcon } from "./StickerPicker";
import StickerPicture from "./StickerPicture";
import StickerSheet from "./StickerSheet";
import "./stickers.css";

type StickerCardProps = {
  sticker: MessageSticker;
  source: StickerSource;
  onClose: () => void;
};

function StickerCard({ sticker, source, onClose }: StickerCardProps) {
  const { t } = useTranslation("chat");
  return (
    <StickerSheet onClose={onClose} title={t("sticker")}>
      <div className="sticker-card">
        <div className="sticker-card-picture"><StickerPicture sticker={sticker} label={t("sticker")} /></div>
        <SaveSticker sticker={sticker} source={source} />
      </div>
    </StickerSheet>
  );
}

function SaveSticker({ sticker, source }: Omit<StickerCardProps, "onClose">) {
  const { t } = useTranslation("chat");
  const library = useStickerStore((s) => s.library);
  const loadFailed = useStickerStore((s) => s.loadFailed);
  const load = useStickerStore((s) => s.load);
  const save = useStickerStore((s) => s.save);
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => load(), [load]);

  async function saveTo(packId: string) {
    if (isSaving) return;
    setIsSaving(true);
    await save(packId, source);
    setIsSaving(false);
  }

  if (!library) {
    return loadFailed
      ? <button type="button" className="settings-btn settings-btn-secondary" onClick={load}>{t("stickersRetry")}</button>
      : <LoadingIndicator />;
  }
  const kept = findSticker(library, sticker.id);
  if (kept) return <p role="status">{t("stickerKept", { pack: kept.pack.name })}</p>;

  return (
    <>
      <h3 className="sticker-card-title">{t("stickerSave")}</h3>
      {library.packs.length > 0 && (
        <div className="sticker-card-packs">
          {library.packs.map((pack) => (
            <button type="button" key={pack.id} className="sticker-card-pack" disabled={isSaving} onClick={() => void saveTo(pack.id)}>
              <span className="sticker-card-icon"><PackIcon pack={pack} /></span>
              <span lang="" dir="auto">{pack.name}</span>
            </button>
          ))}
        </div>
      )}
      {library.packs.length < library.limits.max_packs && <PackNameForm onCreated={(pack) => void saveTo(pack.id)} />}
    </>
  );
}

export default StickerCard;
