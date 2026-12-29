/** ReportedSticker — the picture a report is about, taking it away from everybody, and putting it back. */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AdminReportListItem, MessageSticker } from "../../types";
import StickerPicture from "../stickers/StickerPicture";
import { useStickerModeration } from "./useStickerModeration";

type ReportedStickerProps = { report: AdminReportListItem & { sticker: MessageSticker }; onChanged: () => void };

function ReportedSticker({ report: { id, sticker }, onChanged }: ReportedStickerProps) {
  const { t } = useTranslation("settings");
  const { remove, restore } = useStickerModeration();
  const [isBusy, setIsBusy] = useState(false);

  async function run(act: () => Promise<boolean>) {
    setIsBusy(true);
    const isChanged = await act();
    setIsBusy(false);
    if (isChanged) onChanged();
  }

  return (
    <div className="admin-report-sticker">
      <div className="admin-report-sticker-picture"><StickerPicture sticker={sticker} label={t("platformStickerPicture")} forAdmin /></div>
      {sticker.removed && <p className="admin-report-detail-hint">{t(sticker.file_url ? "platformStickerIsRemoved" : "platformStickerIsPurged")}</p>}
      {!sticker.removed ? (
        <button type="button" className="settings-btn settings-btn-danger" disabled={isBusy} onClick={() => void run(() => remove(id))}>
          {t("platformStickerRemove")}
        </button>
      ) : sticker.file_url && (
        <button type="button" className="settings-btn settings-btn-secondary" disabled={isBusy} onClick={() => void run(() => restore(sticker.id))}>
          {t("platformStickerRestore")}
        </button>
      )}
    </div>
  );
}

export default ReportedSticker;
