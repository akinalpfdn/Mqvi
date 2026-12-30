import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOpenDirectChat } from "../../hooks/useOpenDirectChat";
import { useBlockStore } from "../../stores/blockStore";
import { useFriendStore } from "../../stores/friendStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import type { FriendshipWithUser } from "../../types";
import { friendToUser } from "../../utils/friendUser";
import { searchKey } from "../../utils/mobileSearch";
import { InboxSearch, InboxSheetHeader } from "../layout/MobileInbox";
import FriendAvatar from "../shared/FriendAvatar";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import FriendRequestForm from "./FriendRequestForm";
import FriendSuggestions from "./FriendSuggestions";
import "./PhoneFriends.css";

export function AddFriendButton() {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button className="panel-tab-nav-btn" data-tour="add-friend-tab" aria-label={t("addFriend")} onClick={() => setOpen(true)}>
      <svg viewBox="0 0 24 24" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <circle cx="9" cy="7" r="4" /><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2m3-14v6m-3-3h6" />
      </svg>
    </button>
    <MobileBottomSheet expanded isOpen={open} onClose={close}>
      {open && <section className="phone-add-friend inbox-compose" role="dialog" aria-label={t("addFriend")}>
        <InboxSheetHeader title={t("addFriend")} close={close} />
        <FriendRequestForm />
      </section>}
    </MobileBottomSheet>
  </>;
}

function RequestActions({ id, incoming }: { id: string; incoming: boolean }) {
  const { t } = useTranslation("common");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function respond(accept: boolean) {
    if (pending) return;
    setPending(true);
    const store = useFriendStore.getState();
    const ok = await (accept ? store.acceptRequest(id) : store.declineRequest(id)).catch(() => false);
    setPending(false);
    setFailed(!ok);
  }
  return <>
    {failed && <span role="alert">{t("error")}</span>}
    {incoming && <button className="phone-accept" disabled={pending} aria-label={t("friendAccept")} onClick={() => void respond(true)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 5 5L20 6" /></svg>
    </button>}
    <button disabled={pending} aria-label={t(incoming ? "friendDecline" : "cancelRequest")} onClick={() => void respond(false)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
    </button>
  </>;
}

type Group = "friends" | "incoming" | "outgoing";

export default function PhoneFriends({ preview }: { preview: boolean }) {
  const { t } = useTranslation("common");
  // PhoneNavigation keeps this root mounted below the conversation, including its scroll position.
  const [filter, setFilter] = useState<"all" | "online" | "requests">("all");
  const [query, setQuery] = useState("");
  const friends = useFriendStore((s) => s.friends);
  const incoming = useFriendStore((s) => s.incoming);
  const outgoing = useFriendStore((s) => s.outgoing);
  const requests = filter === "requests";
  const loading = useFriendStore((s) => requests ? s.loadingRequests : s.isLoading);
  const friendless = useFriendStore((s) => s.friendsLoaded && s.friends.length === 0);
  const failed = useFriendStore((s) => requests ? s.requestsFailed : s.friendsFailed);
  const retry = useFriendStore((s) => requests ? s.fetchRequests : s.fetchFriends);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const chat = useOpenDirectChat(!preview);
  const call = useP2PCallStore((s) => s.initiateCall);

  useEffect(() => {
    if (preview) return;
    const store = useFriendStore.getState();
    void store.fetchFriends();
    void store.fetchRequests();
  }, [preview]);

  const key = searchKey(query);
  const matches = (f: FriendshipWithUser) => !blocked.includes(f.user_id) &&
    (!key || searchKey([f.display_name, f.username].join(" ")).includes(key));
  const groups: [Group, FriendshipWithUser[]][] = requests
    ? [["incoming", incoming.filter(matches)], ["outgoing", outgoing.filter(matches)]]
    : [["friends", friends.filter((f) => matches(f) && (filter === "all" || f.user_status !== "offline"))]];
  const empty = key ? "noResults" : requests ? "noPendingRequests"
    : filter === "online" && friends.length ? "noOnlineFriends" : "noFriendsYet";

  function row(friend: FriendshipWithUser, group: Group) {
    const name = friend.display_name ?? friend.username;
    const id = friend.user_id;
    const contact = group === "friends";
    const info = <>
      <strong>{name}</strong>
      <span className="inbox-preview">{(contact && friend.user_custom_status) || "@" + friend.username}</span>
    </>;
    return <div className="inbox-row phone-friend" key={friend.id}>
      <FriendAvatar user={friendToUser(friend)} label={name} size={44} showStatus={contact} />
      {contact ? <>
        <button className="inbox-cell" disabled={chat.opening} onClick={() => void chat.open(id, name)}>
          {info}
        </button>
        <button aria-label={t("voiceCall")} disabled={chat.opening} onClick={() => call(id, "voice")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3H4a2 2 0 0 0-2 2c1 9 8 16 17 17a2 2 0 0 0 2-2v-3l-5-2-2 2a16 16 0 0 1-7-7l2-2z" /></svg>
        </button>
        <button aria-label={t("videoCall")} disabled={chat.opening} onClick={() => call(id, "video")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="3" /><path d="m16 10 6-4v12l-6-4" /></svg>
        </button>
      </> : <>
        <span className="inbox-cell">{info}</span>
        <RequestActions id={friend.id} incoming={group === "incoming"} />
      </>}
    </div>;
  }

  return <section className="friends-view phone-friends">
    <InboxSearch query={query} onChange={setQuery} label={t("friendSearchPlaceholder")} />
    <div className="phone-filters" role="tablist" aria-label={t("friends")}>
      {(["all", "online", "requests"] as const).map((id) => (
        <button key={id} role="tab" aria-selected={id === filter} aria-controls="friend-results"
          aria-label={id === "requests" && incoming.length ? t("friendRequests") + " " + incoming.length : undefined}
          onClick={() => setFilter(id)}>
          {t(id === "all" ? "friendsAll" : id === "online" ? "friendsOnline" : "friendRequests")}
          {id === "requests" && incoming.length > 0 && <span className="fv-tab-count">{incoming.length}</span>}
        </button>
      ))}
    </div>
    {failed && <button className="inbox-requests" onClick={() => void retry()}>{t("errorRetry")}</button>}
    {chat.failed && <p role="alert">{t("dm:openFailed")}</p>}
    <div id="friend-results" role="tabpanel" className="phone-friends-list" key={filter}>
      {groups.map(([group, items]) => items.length > 0 && <section key={group}>
        {group !== "friends" && <h3 className="fv-pending-title">{t(group === "incoming" ? "friendsIncoming" : "friendsOutgoing")} · {items.length}</h3>}
        {items.map((friend) => row(friend, group))}
      </section>)}
      {!failed && groups.every(([, items]) => !items.length) && <p className="fv-empty">{t(loading ? "loading" : empty)}</p>}
      {friendless && !requests && !key && !preview && <FriendSuggestions />}
    </div>
  </section>;
}
