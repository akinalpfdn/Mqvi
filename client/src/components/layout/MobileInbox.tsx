import { searchKey } from "../../utils/mobileSearch";
import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useGroupDMStore } from "../../stores/groupDMStore";
import { inboxRows, groupTime } from "../group/groupInbox";
import GroupRow from "../group/GroupRow";
import GroupInviteRow from "../group/GroupInviteRow";
import NewGroupButton from "../group/NewGroupButton";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { inboxLatest } from "../../stores/dmSync";
import { isCovered } from "../../stores/shared/peerMarks";
import { useFriendStore } from "../../stores/friendStore";
import { draftKey, useMobileStore } from "../../stores/mobileStore";
import { useOpenDirectChat } from "../../hooks/useOpenDirectChat";
import { previewLine, resolvePreview } from "../../stores/shared/dmPreview";
import { deliveryState } from "../../utils/deliveryState";
import { friendToUser } from "../../utils/friendUser";
import { authorDisplayName } from "../../utils/deletedUser";
import type { DMChannelWithUser, DMPreview } from "../../types";
import DeliveryMark from "../chat/DeliveryMark";
import GuideSidebarRow from "../guide/GuideSidebarRow";
import FriendAvatar from "../shared/FriendAvatar";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import "./MobileInbox.css";

type InboxActions = {
  onOpen: (id: string, name: string) => void;
  onMenu: (event: MouseEvent, channel: DMChannelWithUser) => void;
};

export function InboxSearch({ query, onChange, label }: { query: string; label?: string; onChange: (value: string) => void }) {
  const { t } = useTranslation("dm");
  return (
    <label className="inbox-search">
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" />
      </svg>
      <input type="search" aria-label={label ?? t("searchChats")} placeholder={label ?? t("searchChats")}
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

function PreviewText({ preview, user }: { preview: DMPreview; user: DMChannelWithUser["other_user"] }) {
  const { t } = useTranslation("dm");
  switch (preview.kind) {
    case "text": return preview.sticker ? t("chat:sticker") : previewLine(preview.content ?? "", [user]) || t("previewMessage");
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
  const deliveredMark = useDMStore((s) => s.deliveredMarks[id]);
  const readMark = useDMStore((s) => s.readMarks[id]);
  const blocked = useBlockStore((s) => s.blockedUserIds.includes(user.id));
  const known = useBlockStore((s) => s.hasLoaded);
  const longPress = useLongPressContextMenu();
  const draft = useMobileStore((s) => me && known && !blocked && !user.deleted_at ? s.drafts[draftKey(me, "dm", id)]?.text.trim() : undefined);
  const preview = known && !blocked && !user.deleted_at && channel.status === "accepted"
    ? resolvePreview(channel, latest) : undefined;
  const own = preview && preview.user_id === me && preview.kind !== "call";
  const held = preview && preview.id === latest?.id ? latest : undefined;
  const sent = preview && { id: preview.id, created_at: held?.created_at ?? channel.last_message_at ?? "" };
  const tick = sent && deliveryState(true, "dm", undefined, {
    delivered: held?.delivered || isCovered(sent, deliveredMark), read: held?.read || isCovered(sent, readMark),
  });
  const important = !!unread && !channel.is_muted;
  return (
    <div className="inbox-row" data-unread={important}
      onContextMenu={(event) => onMenu(event, channel)} {...longPress}>
      <FriendAvatar user={user} label={name} size={48} showStatus={known && channel.status === "accepted"} />
      <button className="inbox-cell" type="button" onClick={() => onOpen(id, name)}>
        <span className="inbox-line">
          <strong dir="auto">{name}</strong>
          {time && <time dateTime={channel.last_message_at ?? undefined}>{time}</time>}
        </span>
        <span className="inbox-line">
          {own && !draft && tick && <DeliveryMark state={tick} />}
          <span className="inbox-preview" dir="auto">
            {draft ? <><span className="inbox-draft">{t("draft")} · </span>{draft}</>
              : blocked ? chat("blockedMessageReply") : channel.status === "pending"
              ? (channel.initiated_by === me ? t("dmRequestWaiting") : t("messageRequests"))
              : preview ? <PreviewText preview={preview} user={user} /> : channel.last_message_at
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
      </button>
    </div>
  );
}

export function InboxRetry({ className }: { className: string }) {
  const { t } = useTranslation("dm");
  const failed = useDMStore((s) => s.listFailed);
  const loading = useDMStore((s) => s.isLoading);
  const refresh = useDMStore((s) => s.fetchChannels);
  const groupFailed = useGroupDMStore((s) => s.failed);
  if (!failed && !groupFailed) return null;
  return (
    <button type="button" className={className} disabled={loading && !groupFailed} onClick={() => {
        if (failed) void refresh();
        if (groupFailed) useGroupDMStore.getState().invalidate();
      }}>
      {t("retryInbox")}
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
  const groups = useGroupDMStore((s) => s.entries);
  const { rows, invites } = inboxRows(matches, groups, filter);
  const row = (channel: DMChannelWithUser) => (
    <InboxRow key={channel.id} channel={channel} time={time(channel.last_message_at)} onOpen={onOpen} onMenu={onMenu} />
  );
  return (
    <>
      <InboxSearch query={query} onChange={setQuery} />
      <div className="ch-tree inbox-list">
        <InboxRetry className="inbox-requests" />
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
        {invites.map((entry) => <GroupInviteRow key={entry.invitation_id} entry={entry} phone />)}
        {rows.map((item) => item.kind === "direct" ? row(item.dm) :
          <GroupRow key={item.entry.membership_id} entry={item.entry} time={time(groupTime(item.entry))} />)}
        {!failed && !rows.length && !invites.length && !requests.length && (
          <div className="fv-empty">
            {filter ? common("noResults") : loading ? common("loading") : t("emptyInbox")}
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
  const { open, opening, failed } = useOpenDirectChat();
  const friends = useFriendStore((s) => s.friends);
  const loading = useFriendStore((s) => s.isLoading);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const filter = searchKey(query);
  const matches = friends.filter((friend) => !blocked.includes(friend.user_id) &&
    searchKey([friend.display_name, friend.username].join(" ")).includes(filter));

  return (
    <section className="inbox-compose" role="dialog" aria-label={t("newChat")}>
      <InboxSheetHeader title={t("newChat")} close={close} />
      <InboxSearch query={query} onChange={setQuery} />
      <NewGroupButton phone closePicker={close} />
      {failed && <p role="alert">{t("openFailed")}</p>}
      {matches.map((friend) => (
        <div className="inbox-row" key={friend.user_id}>
          <FriendAvatar user={friendToUser(friend)} label={friend.display_name ?? friend.username} size={44} showStatus />
          <button className="inbox-cell" type="button" disabled={opening}
            onClick={() => void open(friend.user_id, friend.display_name ?? friend.username, close)}>
            <strong>{friend.display_name ?? friend.username}</strong>
            <span className="inbox-preview">@{friend.username}</span>
          </button>
        </div>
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
