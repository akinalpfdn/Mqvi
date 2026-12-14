import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useSwipePager } from "../../hooks/useSwipePager";
import { useChannelReadDenied } from "../../hooks/usePhoneChannelAccess";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useChannelStore } from "../../stores/channelStore";
import { useDMStore } from "../../stores/dmStore";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { useMessageStore } from "../../stores/messageStore";
import { useServerStore } from "../../stores/serverStore";
import { BackPriority, hasBackLayer } from "../../utils/backStack";
import MediaGallery from "../viewers/MediaGallery";
import MobilePage from "../layout/MobilePage";
import SharedAttachment from "./SharedAttachment";
import { sharedGroups, sharedTabs, type SharedTab, type SourceMessage } from "./sharedItems";
import "./SharedContent.css";

type Conversation = { mode: "dm" | "text"; channelId: string; serverId?: string; name: string; mobile?: boolean };

export default function SharedContentButton(props: Conversation) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const label = t("sharedContent");
  return <>
    <button type="button" title={label} aria-haspopup="dialog" aria-expanded={open}
      className={props.mobile ? "panel-tab-title-label shared-title" : undefined}
      aria-label={props.mobile ? props.name + ", " + label : label} onClick={() => setOpen(true)}>
      {props.mobile ? props.name : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="9" cy="9" r="2" /><path d="m4 18 5-5 3 3 4-5 5 6" />
      </svg>}
    </button>
    {open && createPortal(<SharedDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

type DialogProps = Conversation & { close: () => void };

function SharedDialog({ mobile, mode, channelId, name, serverId, close }: DialogProps) {
  const { t } = useTranslation("common");
  const activeServer = useServerStore((s) => s.activeServerId);
  const [server] = useState(serverId ?? activeServer ?? undefined);
  const [owner] = useState(() => useAuthStore.getState().user?.id);
  const sameAccount = useAuthStore((s) => !!owner && owner === s.user?.id);
  const dm = useDMStore((s) => mode === "dm" ? s.channels.find((ch) => ch.id === channelId) : undefined);
  const checkingBlocks = useBlockStore((s) => s.isLoading);
  const blocksReady = useBlockStore((s) => s.hasLoaded);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const denied = useChannelReadDenied(mode === "text" ? channelId : undefined, mode === "text" ? server : undefined);
  const listed = useChannelStore((s) => {
    if (!server || mode !== "text") return false;
    const categories = server === activeServer ? s.categories : s.categoriesByServer[server];
    return categories?.some((group) => group.channels.some((ch) => ch.id === channelId)) ?? false;
  });
  const allowed = sameAccount && blocksReady && (mode === "dm"
    ? dm?.status === "accepted" && !dm.other_user.deleted_at && !blocked.includes(dm.other_user.id)
    : listed && !denied);
  const back = useRef<HTMLButtonElement>(null);
  useBackHandler(close, !mobile);

  useLayoutEffect(() => {
    const root = document.getElementById("root");
    const prior = document.activeElement;
    const wasInert = root?.inert;
    if (root) root.inert = true;
    back.current?.focus({ preventScroll: true });
    return () => {
      if (root) root.inert = !!wasInert;
      if (prior instanceof HTMLElement && prior.isConnected && prior.tagName === "BUTTON") prior.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" || useFileViewerStore.getState().item) return;
      event.stopPropagation();
      close();
    }
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [close]);

  const dialog = <section className={mobile ? "shared-content shared-phone" : "shared-content modal-card"}
    role="dialog" aria-modal="true" aria-label={t("sharedContent")}>
    <header>
      <button ref={back} aria-label={t(mobile ? "back" : "close")} onClick={close}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={mobile ? "m15 5-7 7 7 7" : "M6 6l12 12M6 18 18 6"} /></svg>
      </button>
      <h2 dir="auto">{name}</h2>
    </header>
    {allowed ? <SharedResults mode={mode} channelId={channelId} serverId={server} close={close} />
      : <>
        <p role="alert">{t("sharedUnavailable")}</p>
        {sameAccount && !blocksReady && <button className="shared-retry" disabled={checkingBlocks}
          onClick={() => void useBlockStore.getState().fetchBlocked()}>{t("errorRetry")}</button>}
      </>}
  </section>;

  return mobile ? <div className="shared-page">
    <MobilePage onBack={close} priority={BackPriority.Layer} swipeBackAnywhere>{dialog}</MobilePage>
  </div> : <div className="modal-backdrop shared-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
    {dialog}
  </div>;
}

function SharedResults({ mode, channelId, serverId, close }: Omit<DialogProps, "name" | "mobile">) {
  const { t } = useTranslation("common");
  const [index, setIndex] = useState(0);
  const uid = useId();
  const indicator = useRef<HTMLSpanElement>(null);
  const follow = useCallback((offset: number | null) => {
    const line = indicator.current;
    if (!line) return;
    line.toggleAttribute("data-dragging", offset !== null);
    line.style.transform = offset === null ? "" :
      `translateX(${offset * 100}%) scaleX(${1 + .4 * Math.sin(Math.abs(offset) * Math.PI)})`;
  }, []);
  const [confirmed, setConfirmed] = useState<Set<string> | null | undefined>();
  const [attempt, setAttempt] = useState(0);
  const { track, neighbor, select, handlers } = useSwipePager(index, sharedTabs.length, !!confirmed, setIndex,
    () => !!useFileViewerStore.getState().item || hasBackLayer(BackPriority.Overlay), follow);
  const choose = confirmed ? select : setIndex;
  const direct = useDMStore((s) => mode === "dm" ? s.messagesByChannel[channelId] : undefined);
  const channel = useMessageStore((s) => mode === "text" ? s.messagesByChannel[channelId] : undefined);
  const messages = direct ?? channel;

  useEffect(() => {
    let active = true;
    const request = mode === "dm" ? useDMStore.getState().resyncChannel(channelId)
      : useMessageStore.getState().resyncChannel(channelId, serverId);
    void request.catch(() => undefined).then((ids) => {
      if (active) setConfirmed(ids ? new Set(ids) : null);
    });
    return () => { active = false; };
  }, [channelId, serverId, mode, attempt]);

  function jump(messageId: string) {
    close();
    const store = mode === "dm" ? useDMStore.getState() : useMessageStore.getState();
    store.setScrollToMessageId(messageId);
  }

  return <>
    <div className="phone-filters shared-tabs" role="tablist" aria-label={t("sharedContent")}>
      {sharedTabs.map((id, i) => <button key={id} id={uid + id} role="tab" aria-selected={i === index}
        tabIndex={i === index ? 0 : -1} aria-controls={confirmed && i === index ? uid + "-panel" : undefined}
        onClick={() => choose(i)} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const count = sharedTabs.length;
          const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1
            : (i + (event.key === "ArrowRight" ? 1 : -1) + count) % count;
          choose(next);
          document.getElementById(uid + sharedTabs[next])?.focus({ preventScroll: true });
        }}>{t(id)}</button>)}
      <span aria-hidden="true" className="shared-indicator" ref={indicator} style={{ translate: index * 100 + "%" }} />
    </div>
    {confirmed === undefined ? <p role="status">{t("loading")}</p> : confirmed === null ? <>
      <p role="alert">{t("sharedUnavailable")}</p>
      <button className="shared-retry" onClick={() => { setConfirmed(undefined); setAttempt(attempt + 1); }}>{t("errorRetry")}</button>
    </> : <MediaGallery messages={messages ?? []} confirmed={confirmed} onJump={jump}
      mode={mode === "dm" ? "dm" : "channel"} channelId={channelId} serverId={serverId}>
      <div className="shared-pages">
        <div className="shared-track" ref={track} {...handlers} onTouchStart={(event) => {
          // The left edge always belongs to Back. On Media a right swipe can also go back.
          if (event.touches.length === 1 && event.touches[0].clientX <= 24) return;
          if (index > 0) event.stopPropagation();
          handlers.onTouchStart(event);
        }}>
          {sharedTabs.map((tab, i) => i === index || i === neighbor ?
            <div key={tab} className="shared-scroll" role="tabpanel" data-side={Math.sign(i - index)}
              id={i === index ? uid + "-panel" : undefined} aria-labelledby={uid + tab}
              inert={i !== index} aria-hidden={i !== index}>
              <SharedPage tab={tab} confirmed={confirmed} messages={messages} jump={jump} />
            </div> : null)}
        </div>
      </div>
      <footer>{t("sharedRecent", { count: confirmed.size })}</footer>
    </MediaGallery>}
  </>;
}

function SharedPage({ tab, confirmed, messages, jump }: {
  tab: SharedTab; confirmed: Set<string>; messages?: SourceMessage[]; jump: (id: string) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const groups = useMemo(() => messages ? sharedGroups(messages, confirmed, blocked, tab) : null,
    [messages, confirmed, blocked, tab]);
  const calendar = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: "long" }), [i18n.language]);
  return <>
    {groups?.size ? Array.from(groups, ([day, items]) => <section key={day}>
      <h3>{calendar.format(day)}</h3>
      <div className={tab === "sharedMedia" ? "shared-grid" : "shared-list"}>
        {items.map((item) => "file" in item
          ? <SharedAttachment key={item.id} file={item.file} media={tab === "sharedMedia"} />
          : <button key={item.id} className="shared-link" onClick={() => jump(item.messageId)} title={t("sharedJump")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 14 4-4m-6 1-3 3a4 4 0 0 0 6 6l3-3m-4-10 3-3a4 4 0 1 1 6 6l-3 3" /></svg>
            <span><strong>{item.host}</strong><small>{item.author}</small></span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </button>)}
      </div>
    </section>) : <p>{t("noResults")}</p>}
  </>;
}
