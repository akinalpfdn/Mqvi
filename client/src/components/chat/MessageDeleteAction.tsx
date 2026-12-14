import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";

type Props = {
  mobile?: boolean;
  onConfirm: () => void;
  children: ReactNode;
};

export default function MessageDeleteAction({ mobile, onConfirm, children }: Props) {
  const { t } = useTranslation("chat");
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (!asking && restore.current) trigger.current?.focus({ preventScroll: true });
    restore.current = false;
  }, [asking]);

  return (
    <div className="msg-delete" data-asking={asking}>
      <button ref={trigger} type="button" className={mobile ? "mobile-bs-action destructive" : undefined}
        title={t("deleteMessage")} onClick={() => setAsking(true)} hidden={asking}>
        {children}
      </button>
      {asking && <DeleteChoice mobile={mobile} onCancel={(focus) => {
        restore.current = focus;
        setAsking(false);
      }} onConfirm={() => {
        setAsking(false);
        onConfirm();
      }} />}
    </div>
  );
}

function DeleteChoice({ mobile, onCancel, onConfirm }: {
  mobile?: boolean;
  onCancel: (restoreFocus: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("chat");
  const cancel = () => onCancel(true);
  useBackHandler(cancel);
  return (
    <div className="msg-delete-choice" role="group" aria-label={t("deleteMessageConfirm")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          cancel();
        }
      }}
      onBlur={(e) => {
        if (!mobile && !e.currentTarget.contains(e.relatedTarget)) onCancel(false);
      }}>
      <button autoFocus type="button" onClick={cancel}>{t("common:cancel")}</button>
      <button type="button" onClick={onConfirm}>{t("common:delete")}</button>
    </div>
  );
}
