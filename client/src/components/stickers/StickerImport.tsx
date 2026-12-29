/** StickerImport — brings stickers in many at once: the new ones an Android phone has, or files the user chose. */

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { StickerLibrary } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import Growing from "./Growing";
import MarkIcon from "./MarkIcon";
import { useNearView } from "./useNearView";
import { useStickerImport, type ImportItem, type ImportResult, type ItemState } from "./useStickerImport";
import "./stickers.css";

type StickerImportProps = {
  library: StickerLibrary;
  /** What the user chose; without any it is about what lies on the phone. */
  files: File[] | undefined;
  /** Hands over what takes dropped and pasted files. */
  takeFiles: (take: ((files: File[]) => void) | null) => void;
};

function StickerImport({ library, files, takeFiles }: StickerImportProps) {
  const { t } = useTranslation("chat");
  const found = useStickerImport(library, files);
  const { folder, items, marked, progress, result, checking, keptCount, showsKept } = found;
  const isBusy = !!progress;

  const take = useRef(found.addFiles);
  useEffect(() => { take.current = found.addFiles; });
  useEffect(() => {
    takeFiles((more) => take.current(more));
    return () => takeFiles(null);
  }, [takeFiles]);

  const room = Math.max(0, library.limits.max_per_user - library.stickers.length);
  const obstacle = marked.size > room ? t("stickerImportNoRoom", { count: room }) : found.hasStorage ? null : t("stickerQuota");

  return (
    <div className="sticker-import">
      {!files && folder === "none" && (
        <div className="sticker-import-intro">
          <p>{t("stickerFindIntro")}</p>
          <ol className="sticker-import-steps">
            <li>{t("stickerFindStepUse")}</li>
            <li>{t("stickerFindStepAllow")}</li>
          </ol>
          <button type="button" className="settings-btn" onClick={() => void found.choose()}>{t("stickerFindStart")}</button>
        </div>
      )}
      {folder === "failed" && (
        <div className="sticker-import-intro">
          <p role="alert">{t("stickerFindFailed")}</p>
          <button type="button" className="settings-btn" onClick={() => void found.search()}>{t("stickerCutAutoRetry")}</button>
          <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void found.choose()}>{t("stickerFindAgain")}</button>
        </div>
      )}
      {folder === "searching" && <div className="sticker-import-intro"><LoadingIndicator /><p>{t("stickerFinding")}</p></div>}
      {folder === "found" && !checking && items.length === 0 && (
        <div className="sticker-import-intro">
          <p>{t(keptCount > 0 ? "stickerImportAllKept" : "stickerFindNothing")}</p>
          {keptCount === 0 && <button type="button" className="settings-btn" onClick={() => void found.choose()}>{t("stickerFindAgain")}</button>}
        </div>
      )}
      {result && <Outcome result={result} />}
      {checking && <p className="sticker-hint" role="status">{t("stickerImportChecking", checking)}</p>}
      {items.length > 0 && !checking && !progress && (
        <div className="sticker-tools">
          <span>{t(files ? "stickerImportFound" : "stickerImportNew", { count: found.addable })}</span>
          <button type="button" className="sticker-pack-edit" disabled={room === 0 || found.addable === 0} onClick={() => found.markAll(room)}>
            {t("stickerImportMarkAll")}
          </button>
        </div>
      )}
      {keptCount > 0 && !checking && !progress && (
        <div className="sticker-tools sticker-import-kept">
          <span>{t("stickerImportKeptCount", { count: keptCount })}</span>
          <button type="button" className="sticker-pack-edit" aria-pressed={showsKept} onClick={found.toggleKept}>
            {t(showsKept ? "stickerImportHideKept" : "stickerImportShowKept")}
          </button>
        </div>
      )}
      {items.length > 0 && (
        <div className="sticker-grid sticker-import-grid" role="group" aria-label={t("stickers")}>
          <Growing items={items}>
            {(item, index) => (
              <ImportCell key={item.id} item={item} label={t("stickerNumber", { number: index + 1 })} state={found.stateOf(item.id)}
                isMarked={marked.has(item.id)} isBusy={isBusy} onLook={found.look} onToggle={found.toggle} />
            )}
          </Growing>
        </div>
      )}
      {folder === "found" && !progress && (
        <button type="button" className="sticker-pack-edit" onClick={() => void found.forget()}>{t("stickerFindForget")}</button>
      )}

      {(marked.size > 0 || progress) && (
        <div className="sticker-bar">
          {progress ? <>
            <p role="status">{t(progress.isWaiting ? "stickerImportWaiting" : "stickerImportProgress", { done: progress.done, total: progress.total })}</p>
            <progress value={progress.done} max={progress.total} aria-label={t("stickerImportProgress", { done: progress.done, total: progress.total })} />
            <button type="button" className="settings-btn settings-btn-secondary" onClick={found.stop}>{t("stickerImportStop")}</button>
          </> : <>
            <p role="status">{obstacle ?? t("stickerImportMarked", { count: marked.size })}</p>
            <button type="button" className="sticker-pack-edit" onClick={found.clear}>{t("stickerImportClear")}</button>
            <button type="button" className="settings-btn" disabled={!!obstacle} onClick={() => void found.add()}>{t("stickerImportSave")}</button>
          </>}
        </div>
      )}
    </div>
  );
}

function ImportCell({ item, label, state, isMarked, isBusy, onLook, onToggle }: {
  item: ImportItem; label: string; state: ItemState | undefined; isMarked: boolean; isBusy: boolean;
  onLook: (item: ImportItem) => void; onToggle: (id: string) => void;
}) {
  const { t } = useTranslation("chat");
  const cell = useRef<HTMLButtonElement>(null);
  const isNear = useNearView(cell, true);
  useEffect(() => { if (isNear) onLook(item); }, [isNear, item, onLook]);
  const note = state === "kept" ? t("stickerImportKept") : state ? t(state.refused) : undefined;
  return (
    <button ref={cell} type="button" className="sticker-cell" aria-pressed={isMarked} aria-label={note ? `${label}. ${note}` : label} title={note}
      data-state={state === "kept" ? "kept" : state ? "refused" : undefined} disabled={isBusy || !!state} onClick={() => onToggle(item.id)}>
      <span className="sticker-picture">{isNear && <img src={item.src} alt="" draggable={false} decoding="async" />}</span>
      <MarkIcon kind={state && state !== "kept" ? "refused" : state || isMarked ? "on" : "off"} />
    </button>
  );
}

function Outcome({ result }: { result: ImportResult }) {
  const { t } = useTranslation("chat");
  return (
    <div className="sticker-import-result" role="status">
      {result.added > 0 && <p>{t("stickerImportAdded", { count: result.added })}</p>}
      {result.kept > 0 && <p>{t("stickerImportAlready", { count: result.kept })}</p>}
      {Object.entries(result.reasons).map(([reason, count]) => <p key={reason}>{t("stickersNotAdded", { count, reason: t(reason) })}</p>)}
    </div>
  );
}

export default StickerImport;
