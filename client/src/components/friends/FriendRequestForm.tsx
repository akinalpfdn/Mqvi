/** Add a friend: found while typing by name or username, or sent to an exact username. */

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFriendRequest } from "../../hooks/useFriendRequest";
import { usePeopleSearch } from "../../hooks/usePeopleSearch";
import { useRelation } from "../../hooks/useRelation";
import { useFriendStore } from "../../stores/friendStore";
import FoundPeople, { type ListedPerson } from "./FoundPeople";
import FriendSuggestions from "./FriendSuggestions";

function FriendRequestForm() {
  const { t } = useTranslation("common");
  const listId = useId();
  const [typed, setTyped] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const { people, failed } = usePeopleSearch(typed);
  const relationOf = useRelation();
  const { busy, notice, setNotice, send, accept } = useFriendRequest();

  const listed = people?.map((person) => ({ person, relation: relationOf(person) }));
  const at = listed?.findIndex(({ person }) => person.user_id === activeId) ?? -1;
  const active = listed?.[at];

  function change(text: string) {
    setTyped(text);
    setNotice(null);
    setActiveId(undefined);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // The lists write usernames with an @, so people type it too; no username has one.
    const username = typed.trim().replace(/^@/, "");
    if (!username || isSubmitting) return;

    setIsSubmitting(true);
    const res = await send(username);
    setIsSubmitting(false);
    if (res?.success) {
      setTyped("");
      setNotice({ tone: "success", message: t("friendRequestSent", { username }) });
    } else if (listed?.length && (res?.code === "friend_user_not_found" || res?.code === "friend_invalid_username")) {
      setNotice({ tone: "info", message: t("friendPickFromList") });
    }
  }

  /** Nothing to do for a friend or a request already sent. */
  function pick({ person, relation }: ListedPerson) {
    if (relation === "none") {
      void send(person.username);
    } else if (relation === "incoming") {
      const request = useFriendStore.getState().incoming.find((r) => r.user_id === person.user_id)?.id ?? person.request_id;
      if (request) void accept(request, person.username);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape" && typed) {
      e.preventDefault();
      e.stopPropagation();
      change("");
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && listed?.length) {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? at + 1 : at < 0 ? listed.length - 1 : at - 1;
      // Past either end is the field itself again, where Enter sends what is typed.
      setActiveId(listed[next]?.person.user_id);
    } else if (e.key === "Enter" && active) {
      e.preventDefault();
      pick(active);
    }
  }

  return (
    <div className="frf-container">
      <h3 className="frf-title">{t("addFriend")}</h3>
      <p className="frf-desc">{t("addFriendDesc")}</p>

      <form className="frf-form" onSubmit={handleSubmit}>
        <input
          className="frf-input"
          type="text"
          role="combobox"
          aria-expanded={!!listed?.length}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active && `${listId}-${active.person.user_id}`}
          aria-label={t("addFriendPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          data-tour="add-friend-input"
          placeholder={t("addFriendPlaceholder")}
          value={typed}
          onChange={(e) => change(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isSubmitting}
          autoFocus
        />
        <button
          className="frf-btn"
          type="submit"
          disabled={isSubmitting || typed.trim().length === 0}
        >
          {isSubmitting ? t("loading") : t("friendSendRequest")}
        </button>
      </form>

      {notice && (
        <div className={`frf-result frf-${notice.tone}`} role="status">
          {notice.message}
        </div>
      )}
      {failed && <div className="frf-result frf-info" role="status">{t("friendSearchFailed")}</div>}

      {listed
        ? <FoundPeople id={listId} people={listed} activeId={active?.person.user_id} busy={busy} onPick={pick} />
        : <FriendSuggestions />}
    </div>
  );
}

export default FriendRequestForm;
