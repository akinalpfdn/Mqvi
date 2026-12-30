import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useFriendRequest } from "../../hooks/useFriendRequest";
import { useLeavingRows } from "../../hooks/useLeavingRows";
import { useRelation } from "../../hooks/useRelation";
import { useFriendStore, type ListedSuggestion } from "../../stores/friendStore";
import { useToastStore } from "../../stores/toastStore";
import PersonRow from "./PersonRow";
import { isOpen, RELATION_TEXT } from "./relationText";

const userId = (person: ListedSuggestion) => person.user_id;

/** "People you may know": why they are there, Add, and a cross. Shows nothing while there is nobody. */
export default function FriendSuggestions() {
  const { t } = useTranslation("common");
  const { rows, left } = useLeavingRows(useFriendStore((s) => s.suggestions), userId);
  const connections = useFriendStore((s) => s.connections);
  const loadSuggestions = useFriendStore((s) => s.loadSuggestions);
  const addSuggested = useFriendStore((s) => s.addSuggested);
  const dismissSuggestion = useFriendStore((s) => s.dismissSuggestion);
  const relationOf = useRelation();
  const { busy, notice, run } = useFriendRequest();
  const addToast = useToastStore((s) => s.addToast);

  const settleSuggestions = useFriendStore((s) => s.settleSuggestions);
  useEffect(() => settleSuggestions, [settleSuggestions]);
  // Again after a connection comes back: what happened meanwhile was not told.
  useEffect(() => { void loadSuggestions(); }, [connections, loadSuggestions]);

  if (!rows.length && !notice) return null;

  function reason(person: ListedSuggestion) {
    return [
      person.mutual_friends > 0 && t("suggestionMutual", { count: person.mutual_friends }),
      person.same_group && t("suggestionGroup"),
      person.same_server && t("suggestionServer"),
    ].filter(Boolean).join(" · ");
  }

  async function dismiss(person: ListedSuggestion) {
    if (!await dismissSuggestion(person.user_id)) addToast("error", t("error"));
  }

  return (
    <section className="friend-suggestions" aria-label={t("suggestionsTitle")}>
      <h3 className="fv-pending-title">{t("suggestionsTitle")}</h3>
      {notice && <div className={`frf-result frf-${notice.tone}`} role="status">{notice.message}</div>}
      {rows.map(({ item, leaving }) => {
        const relation = relationOf({ user_id: item.user_id, relation: "none" });
        const sending = busy.has(item.username);
        return (
          <div key={item.user_id} className="friend-suggestion" data-leaving={leaving || undefined} inert={leaving}
            onAnimationEnd={(e) => { if (leaving && e.target === e.currentTarget) left(item.user_id); }}>
            <PersonRow person={item} detail={reason(item)}>
              {isOpen(relation) ? <>
                <button className="frf-add" disabled={sending}
                  onClick={() => void run(item.username, () => addSuggested(item))}>
                  {t(RELATION_TEXT[relation])}
                </button>
                <button className="fi-btn fi-btn-remove" disabled={sending} title={t("suggestionDismiss")}
                  aria-label={t("suggestionDismiss")} onClick={() => void dismiss(item)}>
                  &#10005;
                </button>
              </> : <span className="frf-state">{t(RELATION_TEXT[relation])}</span>}
            </PersonRow>
          </div>
        );
      })}
    </section>
  );
}
