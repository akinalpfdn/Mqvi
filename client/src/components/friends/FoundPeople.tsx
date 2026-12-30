import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { FoundPerson, FriendRelation } from "../../types";
import PersonRow from "./PersonRow";
import { isOpen, RELATION_TEXT } from "./relationText";

export type ListedPerson = { person: FoundPerson; relation: FriendRelation };

type Props = {
  id: string;
  people: ListedPerson[];
  activeId?: string;
  busy: ReadonlySet<string>;
  onPick: (listed: ListedPerson) => void;
};

/** What typing found. The whole row is the press; the field keeps the focus and moves through it with the arrows. */
export default function FoundPeople({ id, people, activeId, busy, onPick }: Props) {
  const { t } = useTranslation("common");
  useEffect(() => {
    if (activeId) document.getElementById(`${id}-${activeId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [id, activeId]);

  if (!people.length) return <p className="fv-empty">{t("friendSearchEmpty")}</p>;
  return (
    <div id={id} role="listbox" aria-label={t("addFriend")} className="fv-list">
      {people.map((listed) => {
        const { person, relation } = listed;
        const active = person.user_id === activeId;
        return (
          <PersonRow
            key={person.user_id}
            id={`${id}-${person.user_id}`}
            person={person}
            detail={relation === "incoming" ? t("friendAskedYou") : undefined}
            className={`frf-found${active ? " active" : ""}`}
            role="option"
            aria-selected={active}
            aria-disabled={!isOpen(relation) || busy.has(person.username)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(listed)}
          >
            <span className={isOpen(relation) ? "frf-add" : "frf-state"}>{t(RELATION_TEXT[relation])}</span>
          </PersonRow>
        );
      })}
    </div>
  );
}
