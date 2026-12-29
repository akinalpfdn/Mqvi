/** StickerCard — a sticker from a message, large, to save it with one press. */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StickerSource } from "../../api/stickers";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import type { MessageSticker } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import { SavedIcon } from "./StickerIcons";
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

  async function handleSave() {
    if (isSaving) return;
    setIsSaving(true);
    await save(source);
    setIsSaving(false);
  }

  if (!library) {
    return loadFailed
      ? <button type="button" className="settings-btn settings-btn-secondary" onClick={load}>{t("stickersRetry")}</button>
      : <LoadingIndicator />;
  }
  if (findSticker(library, sticker.id)) {
    return (
      <p role="status" className="sticker-card-kept">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
        {t("stickerKept")}
      </p>
    );
  }
  return (
    <button type="button" className="settings-btn sticker-card-save" disabled={isSaving} onClick={() => void handleSave()}>
      <SavedIcon />
      {t("stickerSave")}
    </button>
  );
}

export default StickerCard;
