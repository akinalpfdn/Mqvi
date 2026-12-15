import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopUpdate } from "../../types/desktopUpdate";
import LoadingIndicator from "./LoadingIndicator";

type ActiveUpdate = Exclude<DesktopUpdate, { status: "idle" }>;

export default function RequiredDesktopUpdate({ state }: { state: ActiveUpdate }) {
  const { t } = useTranslation("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const [stalledAt, setStalledAt] = useState<ActiveUpdate>();
  const { status, progress, version } = state;
  const failed = status === "downloadFailed" || status === "installFailed";

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    // Native modality includes body portals. Also block app-wide keyboard shortcuts.
    node.showModal();
    const blockShortcut = (event: KeyboardEvent) => event.stopImmediatePropagation();
    window.addEventListener("keydown", blockShortcut, true);
    window.addEventListener("keyup", blockShortcut, true);
    return () => {
      window.removeEventListener("keydown", blockShortcut, true);
      window.removeEventListener("keyup", blockShortcut, true);
      node.close();
    };
  }, []);

  useEffect(() => {
    if (status !== "ready") return;
    // Show the completed progress bar even when the installer was already cached.
    const timer = window.setTimeout(() => void window.electronAPI?.installUpdate(), 1000);
    return () => window.clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (failed) return;
    // Some native installers can stop reporting progress without rejecting.
    const timer = window.setTimeout(() => setStalledAt(state), 90_000);
    return () => window.clearTimeout(timer);
  }, [failed, state]);

  return (
    <dialog ref={dialog} className="download-prompt-overlay desktop-update"
      aria-labelledby="desktop-update-title" aria-describedby="desktop-update-description"
      onCancel={(event) => event.preventDefault()}>
      <div className="download-prompt-modal">
        {!failed && <LoadingIndicator decorative />}
        <h3 id="desktop-update-title">{t("updateRequiredTitle")}</h3>
        <p id="desktop-update-description" role={failed ? "alert" : "status"}>
          {status === "downloadFailed" ? t("desktopDownloadFailed")
            : status === "installFailed" ? t("desktopInstallFailed")
            : t("desktopUpdateRequired")}
        </p>
        {!failed && <>
          <div className="desktop-update-label">
            <span>{status === "downloading" ? t("desktopDownloading", { version }) : t("desktopInstalling", { version })}</span>
            <span>{progress}%</span>
          </div>
          <progress value={progress} max={100} aria-label={t("desktopUpdateProgress")} />
        </>}
        {(failed || stalledAt === state) && (
          <button type="button" className="download-prompt-btn-primary"
            onClick={() => status === "downloadFailed"
              ? window.electronAPI?.retryUpdate()
              : window.electronAPI?.relaunch()}>
            {status === "downloadFailed" ? t("errorRetry") : t("desktopRestart")}
          </button>
        )}
      </div>
    </dialog>
  );
}
