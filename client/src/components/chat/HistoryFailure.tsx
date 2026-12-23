/** HistoryFailure — a conversation that could not be brought up to date: says so and offers another try. */

import { useTranslation } from "react-i18next";

type HistoryFailureProps = {
  /** Messages are on screen; some may be missing among them. */
  hasRows: boolean;
  onRetry: () => void;
};

function HistoryFailure({ hasRows, onRetry }: HistoryFailureProps) {
  const { t } = useTranslation("chat");

  return (
    <div className={hasRows ? "msg-history-failure" : "msg-welcome msg-history-failure-empty"} role="status">
      <p>{t(hasRows ? "messagesMayBeMissing" : "messagesLoadFailed")}</p>
      <button type="button" onClick={onRetry}>{t("common:errorRetry")}</button>
    </div>
  );
}

export default HistoryFailure;
