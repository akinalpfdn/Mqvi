import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { inboxLatest, useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { draftKey, useMobileStore } from "../../stores/mobileStore";
import { useUIStore } from "../../stores/uiStore";
import { resolvePreview } from "../../stores/shared/dmPreview";
import { friendToUser } from "../../utils/friendUser";
import { authorAvatarURL, authorDisplayName } from "../../utils/deletedUser";
import type { DMChannelWithUser, DMPreview, FriendshipWithUser } from "../../types";
import DeliveryMark from "../chat/DeliveryMark";
import GuideSidebarRow from "../guide/GuideSidebarRow";
import Avatar from "../shared/Avatar";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import UserAvatarButton from "../shared/UserAvatarButton";
import "./MobileInbox.css";

type InboxActions = {
  onOpen: (id: string, name: string) => void;
  onMenu: (event: MouseEvent, channel: DMChannelWithUser) => void;
};

function searchKey(text: string) {
  return text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("ı", "i").trim();
}

function InboxSearch({ query, onChange }: { query: string; onChange: (value: string) => void }) {
  const { t } = useTranslation("dm");
  return (
    <label className="inbox-search">
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" />
      </svg>
      <input type="search" aria-label={t("searchChats")} placeholder={t("searchChats")}
        autoComplete="off" value={query} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function useInboxTime() {
  const { t, i18n } = useTranslation("chat");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setNow(new Date());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(refresh, Math.max(0, tomorrow.getTime() - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [now]);
  return useMemo(() => {
    const clock = new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" });
    const calendar = new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" });
    const year = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short" });
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return (timestamp: string | null) => {
      if (!timestamp) return "";
      const date = new Date(timestamp);
      if (!Number.isFinite(date.getTime())) return "";
      if (date.toDateString() === now.toDateString()) return clock.format(date);
      if (date.toDateString() === yesterday.toDateString()) return t("yesterday");
      return date.getFullYear() === now.getFullYear() ? calendar.format(date) : year.format(date);
    };
  }, [i18n.language, now, t]);
}

function PreviewText({ preview }: { preview: DMPreview }) {
  const { t } = useTranslation("dm");
  switch (preview.kind) {
    case "text": return preview.content?.replace(/\s+/g, " ").trim() || t("previewMessage");
    case "image": return t("previewPhoto");
    case "video": return t("previewVideo");
    case "audio": return t("previewAudio");
    case "file": return t("previewFile");
    case "encrypted": return t("previewEncrypted");
    case "call": {
      if (preview.call_meta?.outcome === "missed") return t("previewMissed");
      if (preview.call_meta?.outcome === "declined") return t("previewDeclined");
      return preview.call_meta?.call_type === "video" ? t("videoCall") : t("voiceCall");
    }
    default: return t("previewMessage");
  }
}

function InboxRow({ channel, time, onOpen, onMenu }: InboxActions & { channel: DMChannelWithUser; time: string }) {
  const { t } = useTranslation("dm");
  const { t: chat } = useTranslation("chat");
  const me = useAuthStore((s) => s.user?.id);
  const { id, other_user: user } = channel;
  const name = authorDisplayName(user);
  const unread = useDMStore((s) => s.dmUnreadCounts[id] ?? 0);
  const latest = useDMStore((s) => inboxLatest(s, channel));
  const delivered = useDMStore((s) => s.deliveredMarks[id]?.message_id);
  const blocked = useBlockStore((s) => s.blockedUserIds.includes(user.id));
  const known = useBlockStore((s) => s.hasLoaded);
  const longPress = useLongPressContextMenu();
  const draft = useMobileStore((s) => me && known && !blocked && !user.deleted_at ? s.drafts[draftKey(me, "dm", id)]?.text.trim() : undefined);
  const preview = known && !blocked && !user.deleted_at && channel.status === "accepted"
    ? resolvePreview(channel, latest) : undefined;
  const own = preview && preview.user_id === me && preview.kind !== "call";
  const tick = preview && (preview.id === delivered || (preview.id === latest?.id && latest.delivered));
  const important = !!unread && !channel.is_muted;
  return (
    <button className="inbox-row" data-unread={important} onClick={() => onOpen(id, name)}
      onContextMenu={(event) => onMenu(event, channel)} {...longPress}>
      <UserAvatarButton user={user} label={name}>
        <Avatar name={name} avatarUrl={authorAvatarURL(user)} size={48} isCircle />
      </UserAvatarButton>
      <span className="inbox-cell">
        <span className="inbox-line">
          <strong dir="auto">{name}</strong>
          {time && <time dateTime={channel.last_message_at ?? undefined}>{time}</time>}
        </span>
        <span className="inbox-line">
          {own && !draft && <DeliveryMark state={tick ? "delivered" : "sent"} />}
          <span className="inbox-preview" dir="auto">
            {draft ? <><span className="inbox-draft">{t("draft")} · </span>{draft}</>
              : blocked ? chat("blockedMessageReply") : channel.status === "pending"
              ? (channel.initiated_by === me ? t("dmRequestWaiting") : t("messageRequests"))
              : preview ? <PreviewText preview={preview} /> : channel.last_message_at
                ? t(channel.e2ee_enabled ? "previewEncrypted" : "previewMessage") : t("noMessages")}
          </span>
          {channel.is_pinned && <svg className="inbox-status" viewBox="0 0 24 24" role="img" aria-label={t("pinned")}>
            <path d="M15 3l6 6-3 1-4 5v4l-9-9h4l5-4zM9 15l-6 6" />
          </svg>}
          {channel.is_muted && <svg className="inbox-status" viewBox="0 0 24 24" role="img" aria-label={t("muted")}>
            <path d="M3 3l18 18M6 6v9l-2 2h13M9 4a6 6 0 0 1 9 5v5M10 20q2 2 4 0" />
          </svg>}
          {unread > 0 && <span className="ch-tree-badge">{unread > 99 ? "99+" : unread}</span>}
        </span>
      </span>
    </button>
  );
}

export default function MobileInbox({ onOpen, onMenu }: InboxActions) {
  const { t } = useTranslation("dm");
  const { t: common } = useTranslation("common");
  const channels = useDMStore((s) => s.channels);
  const loading = useDMStore((s) => s.isLoading);
  const failed = useDMStore((s) => s.listFailed);
  const me = useAuthStore((s) => s.user?.id);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [collapsedSearch, setCollapsedSearch] = useState(false);
  const time = useInboxTime();
  const filter = searchKey(query);
  const requestsOpen = filter ? !collapsedSearch : expanded;
  const requests: DMChannelWithUser[] = [];
  const matches: DMChannelWithUser[] = [];
  for (const dm of channels) {
    const user = dm.other_user;
    if (filter && !searchKey(authorDisplayName(user)).includes(filter) &&
        (user.deleted_at || !searchKey(user.username).includes(filter))) continue;
    if (dm.status === "pending" && dm.initiated_by !== me) requests.push(dm);
    else matches.push(dm);
  }
  const row = (channel: DMChannelWithUser) => (
    <InboxRow key={channel.id} channel={channel} time={time(channel.last_message_at)} onOpen={onOpen} onMenu={onMenu} />
  );
  return (
    <>
      <InboxSearch query={query} onChange={setQuery} />
      <div className="ch-tree inbox-list">
        {!filter && <GuideSidebarRow />}
        {requests.length > 0 && (
          <>
            <button className="inbox-requests" aria-expanded={requestsOpen}
              onClick={() => filter ? setCollapsedSearch((v) => !v) : setExpanded((v) => !v)}>
              <span>{t("messageRequests")}</span>
              <span className="ch-tree-badge">{requests.length}</span>
              <span aria-hidden="true">{requestsOpen ? "⌃" : "⌄"}</span>
            </button>
            {requestsOpen && requests.map(row)}
          </>
        )}
        {matches.map(row)}
        {!matches.length && !requests.length && (
          <div className="fv-empty">
            {filter ? common("noResults") : loading ? common("loading") : failed ? (
              <button className="inbox-requests" onClick={() => void useDMStore.getState().fetchChannels()}>
                {t("retryInbox")}
              </button>
            ) : t("emptyInbox")}
          </div>
        )}
      </div>
    </>
  );
}

export function InboxSheetHeader({ title, close, focusClose = false }: { title: string; close: () => void; focusClose?: boolean }) {
  const { t: common } = useTranslation("common");
  return (
    <header className="phone-header panel-tab-bar mobile">
      <h2 className="panel-tab-title"><span className="panel-tab-title-label">{title}</span></h2>
      <button className="panel-tab-nav-btn" autoFocus={focusClose} onClick={close} aria-label={common("close")}>
        <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M6 6l12 12M6 18 18 6" /></svg>
      </button>
    </header>
  );
}

function NewChatPicker({ close }: { close: () => void }) {
  const { t } = useTranslation("dm");
  const { t: common } = useTranslation("common");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(true);
  const friends = useFriendStore((s) => s.friends);
  const loading = useFriendStore((s) => s.isLoading);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const filter = searchKey(query);
  const matches = friends.filter((friend) => !blocked.includes(friend.user_id) &&
    searchKey([friend.display_name, friend.username].join(" ")).includes(filter));
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function start(friend: FriendshipWithUser) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const dm = useDMStore.getState();
    const existing = dm.channels.find((ch) => ch.other_user.id === friend.user_id);
    const id = existing?.id ?? await dm.createOrGetChannel(friend.user_id).catch(() => null);
    if (!active.current) return;
    if (!id || useBlockStore.getState().isBlocked(friend.user_id)) {
      setFailed(true);
      setBusy(false);
      return;
    }
    close();
    dm.selectDM(id);
    useUIStore.getState().openTab(id, "dm", friend.display_name ?? friend.username);
    void dm.fetchMessages(id);
  }

  return (
    <section className="inbox-compose" role="dialog" aria-label={t("newChat")}>
      <InboxSheetHeader title={t("newChat")} close={close} />
      <InboxSearch query={query} onChange={setQuery} />
      {failed && <p role="alert">{t("openFailed")}</p>}
      {matches.map((friend) => (
        <button className="inbox-row" key={friend.user_id} disabled={busy} onClick={() => void start(friend)}>
          <UserAvatarButton user={friendToUser(friend)} label={friend.display_name ?? friend.username}>
            <Avatar name={friend.display_name ?? friend.username} avatarUrl={friend.avatar_url} size={44} />
          </UserAvatarButton>
          <span className="inbox-cell">
            <strong>{friend.display_name ?? friend.username}</strong>
            <span className="inbox-preview">@{friend.username}</span>
          </span>
        </button>
      ))}
      {!matches.length && <div className="fv-empty">{loading ? common("loading") : common("noResults")}</div>}
      {!friends.length && !loading && <button className="inbox-requests" onClick={() => {
        close();
        useMobileStore.getState().showRoot("friends");
      }}>{common("friends")}</button>}
    </section>
  );
}

export function NewChatButton() {
  const { t } = useTranslation("dm");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button className="panel-tab-nav-btn" aria-label={t("newChat")} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M17 4l3 3M10 11l9-9 3 3-9 9-4 1z" />
        </svg>
      </button>
      <MobileBottomSheet isOpen={open} onClose={close}>
        {open && <NewChatPicker close={close} />}
      </MobileBottomSheet>
    </>
  );
}
