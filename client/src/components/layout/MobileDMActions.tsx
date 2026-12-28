import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ContextMenuItem } from "../../hooks/useContextMenu";
import type { DMChannelWithUser } from "../../types";
import { authorDisplayName, isAuthorDeleted } from "../../utils/deletedUser";
import DMCallButtons from "../dm/DMCallButtons";
import DMCallStrip from "../dm/DMCallStrip";
import { DMMuteOptions } from "../dm/DMMuteDurationPicker";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import { InboxSheetHeader } from "./MobileInbox";

type Props = {
  channel: DMChannelWithUser;
  quickActions: (showMute: () => void) => Record<"pin" | "mute" | "read", ContextMenuItem>;
  more: ContextMenuItem[];
  onClose: () => void;
};

export default function MobileDMActions({ channel, quickActions, more, onClose }: Props) {
  const { t } = useTranslation("dm");
  const { t: common } = useTranslation("common");
  const [page, setPage] = useState<"main" | "more" | "mute">("main");
  const dialog = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (page !== "mute") dialog.current?.focus({ preventScroll: true });
  }, [page]);
  const { other_user: user, is_pinned: pinned, is_muted: muted } = channel;
  const name = authorDisplayName(user);
  const quick = quickActions(() => setPage("mute"));
  const back = () => page === "more" ? setPage("main") : onClose();

  function run(item: ContextMenuItem) {
    if (item !== quick.mute || muted) onClose();
    item.onClick();
  }

  function shortcut(item: ContextMenuItem, label: string, icon: ReactNode, active?: boolean) {
    return (
      <button type="button" aria-label={item.label} disabled={item.disabled}
        data-active={active} onClick={() => run(item)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
        <span>{label}</span>
      </button>
    );
  }

  return (
    <MobileBottomSheet expanded isOpen onClose={onClose} onBack={back}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-label={name} className="inbox-actions"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            back();
          }
        }}>
        {page === "main" && (
          <>
            <header className="phone-header panel-tab-bar mobile">
              <div className="inbox-identity">
                <strong dir="auto">{name}</strong>
                {!isAuthorDeleted(user) && <span dir="ltr">@{user.username}</span>}
              </div>
              {!isAuthorDeleted(user) && (
                <div className="panel-tab-actions">
                  <DMCallButtons otherUserId={user.id} iconSize={22} onCall={onClose} />
                </div>
              )}
            </header>
            {!isAuthorDeleted(user) && <DMCallStrip otherUserId={user.id} onContinue={onClose} />}
            <div className="inbox-shortcuts">
              {shortcut(quick.pin, t(pinned ? "quickUnpin" : "quickPin"),
                pinned ? <path d="M3 3l18 18M10 6l5-3 6 6-4 2M6 9l-2 2 9 9 2-2M9 15l-6 6" />
                  : <path d="M15 3l6 6-3 1-4 5v4l-9-9h4l5-4zM9 15l-6 6" />, pinned)}
              {shortcut(quick.mute, t(muted ? "quickUnmute" : "quickMute"),
                muted ? <path d="M6 10a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 20q2 2 4 0" />
                  : <path d="M3 3l18 18M6 6v9l-2 2h13M9 4a6 6 0 0 1 9 5v5M10 20q2 2 4 0" />, muted)}
              {shortcut(quick.read, t("quickRead"), <path d="m2 12 4 4L16 6m-6 8 3 3L23 7" />)}
              <button type="button" aria-label={t("moreActions")} onClick={() => setPage("more")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.1m6.9 0h.1m6.9 0h.1" strokeWidth="3" /></svg>
                <span>{t("quickMore")}</span>
              </button>
            </div>
          </>
        )}
        {page === "more" && (
          <>
            <header className="phone-header panel-tab-bar mobile">
              <button type="button" className="inbox-actions-back" aria-label={t("moreActions") + ", " + common("back")} onClick={back}>
                <svg viewBox="0 0 24 24" strokeWidth="2" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
                <span>{t("moreActions")}</span>
              </button>
            </header>
            {more.map((item, index) => (
              <div key={item.label}>
                {index > 0 && item.separator && <div className="ctx-separator" />}
                <button type="button" className={`mobile-bs-action${item.danger ? " destructive" : ""}`}
                  disabled={item.disabled} data-tour={item.tour} onClick={() => run(item)}>
                  {item.label}
                </button>
              </div>
            ))}
          </>
        )}
        {page === "mute" && (
          <>
            <InboxSheetHeader title={t("muteDM")} close={onClose} focusClose />
            <DMMuteOptions mobile channelId={channel.id} onClose={onClose} />
          </>
        )}
      </section>
    </MobileBottomSheet>
  );
}
