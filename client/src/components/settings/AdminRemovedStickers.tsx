/** AdminRemovedStickers — the pictures admins took from everybody. One opens to be put back, or deleted for good. */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listRemovedStickers } from "../../api/admin";
import { useConfirmStore } from "../../stores/confirmStore";
import type { RemovedSticker } from "../../types";
import Modal from "../shared/Modal";
import StickerPicture from "../stickers/StickerPicture";
import { REPORT_REASON_KEYS } from "./reportReasons";
import { useStickerModeration } from "./useStickerModeration";

const PAGE = 60;

function AdminRemovedStickers() {
  const { t } = useTranslation("settings");
  const { restore, purge } = useStickerModeration();
  const [stickers, setStickers] = useState<RemovedSticker[] | null>(null);
  const [total, setTotal] = useState(0);
  const [isFailed, setIsFailed] = useState(false);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const read = useCallback((offset: number) => listRemovedStickers(PAGE, offset).then((res) => {
    setIsFailed(!res.success);
    if (!res.success || !res.data) return;
    const { stickers: page, total: all } = res.data;
    // One removed meanwhile moves the rest down by one, so a page can repeat what is shown.
    setStickers((held) => [...(held ?? []), ...page.filter((s) => !held?.some((other) => other.id === s.id))]);
    setTotal(all);
  }), []);
  useEffect(() => { void read(0); }, [read]);

  const opened = stickers?.find((s) => s.id === openedId);
  // The question lies on top, and Escape is its own.
  const handleClose = useCallback(() => { if (!useConfirmStore.getState().options) setOpenedId(null); }, []);

  async function run(act: (id: string) => Promise<boolean>, id: string) {
    setIsBusy(true);
    const isGone = await act(id);
    setIsBusy(false);
    if (!isGone) return;
    setOpenedId(null);
    setStickers((held) => held?.filter((s) => s.id !== id) ?? null);
    setTotal((n) => n - 1);
  }

  const labelOf = (sticker: RemovedSticker) => t("platformStickerRemovedAt", { date: new Date(sticker.removed_at).toLocaleString() });

  return (
    <div className="admin-report-list">
      <div className="admin-report-toolbar">
        <p className="admin-removed-hint">{t("platformStickersRemovedHint")}</p>
        {stickers && <span className="admin-report-count">{total}</span>}
      </div>
      {isFailed && (
        <p role="alert" className="admin-report-no-attach">
          {t("platformStickersLoadError")}{" "}
          <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void read(stickers?.length ?? 0)}>{t("platformStickersRetry")}</button>
        </p>
      )}
      {!stickers ? !isFailed && <p className="no-channel">{t("loading")}</p>
        : stickers.length === 0 ? <p className="no-channel">{t("platformStickersRemovedNone")}</p>
        : (
          <div className="admin-removed-stickers">
            <div className="sticker-grid">
              {stickers.map((sticker) => (
                <button type="button" key={sticker.id} className="sticker-cell" aria-haspopup="dialog" aria-label={labelOf(sticker)} title={labelOf(sticker)}
                  onClick={() => setOpenedId(sticker.id)}>
                  <StickerPicture sticker={sticker} label="" forAdmin />
                </button>
              ))}
            </div>
            {stickers.length < total && (
              <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void read(stickers.length)}>{t("platformStickersMore")}</button>
            )}
          </div>
        )}

      {opened && (
        <Modal isOpen onClose={handleClose} title={t("platformStickerRemovedTitle")}>
          <div className="admin-removed-sticker">
            <div className="sticker-card-picture"><StickerPicture sticker={opened} label={t("platformStickerRemovedTitle")} forAdmin /></div>
            <dl className="admin-report-detail-meta">
              <dt>{t("platformReportDate")}</dt>
              <dd>{new Date(opened.removed_at).toLocaleString()}</dd>
              <dt>{t("platformStickerRemovedBy")}</dt>
              <dd>{opened.removed_by_username ? `@${opened.removed_by_username}` : "—"}</dd>
              {opened.report_id && <>
                <dt>{t("platformReportReported")}</dt>
                <dd>{opened.reported_username ? `@${opened.reported_username}` : "—"}</dd>
                <dt>{t("platformReportReason")}</dt>
                <dd>{t(REPORT_REASON_KEYS[opened.reason ?? ""] ?? "platformReportReasonOther")}</dd>
                <dt>{t("platformReportDescription")}</dt>
                <dd dir="auto">{opened.description}</dd>
              </>}
            </dl>
            <div className="modal-actions">
              <button type="button" className="settings-btn settings-btn-danger" disabled={isBusy} onClick={() => void run(purge, opened.id)}>{t("platformStickerPurge")}</button>
              <button type="button" className="settings-btn" disabled={isBusy} onClick={() => void run(restore, opened.id)}>{t("platformStickerRestore")}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default AdminRemovedStickers;
