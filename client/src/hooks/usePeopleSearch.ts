import { useEffect, useState } from "react";
import { searchPeople } from "../api/friends";
import { useBlockStore } from "../stores/blockStore";
import type { FoundPerson } from "../types";

const WAIT_MS = 200;
/** The server asks for as many, and finds nothing for a text longer than any name. */
const MIN_LETTERS = 2;
const MAX_LETTERS = 64;

type Answer = { people: FoundPerson[]; failed: boolean };

/**
 * People found while typing. The last question wins: an answer to an earlier one is dropped, and what was found stays
 * on screen until the next answer. `people` is undefined while there is nothing to say: too little typed, no answer
 * yet, or a server that cannot search.
 */
export function usePeopleSearch(typed: string): { people?: FoundPerson[]; failed: boolean } {
  const text = typed.trim();
  const letters = [...text].length;
  const question = letters >= MIN_LETTERS && letters <= MAX_LETTERS ? text : "";
  const [answer, setAnswer] = useState<Answer>();
  const blocked = useBlockStore((s) => s.blockedUserIds);
  // The next name must not open on what the last one found.
  if (!question && answer) setAnswer(undefined);

  useEffect(() => {
    if (!question) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const res = await searchPeople(question, abort.signal).catch(() => null);
      if (abort.signal.aborted) return;
      if (res?.success) setAnswer({ people: res.data ?? [], failed: false });
      else if (res?.httpStatus === 404 || res?.httpStatus === 405) setAnswer(undefined);
      else setAnswer({ people: [], failed: true });
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [question]);

  if (!question || !answer) return { failed: false };
  if (answer.failed) return { failed: true };
  return { people: answer.people.filter((p) => !blocked.includes(p.user_id)), failed: false };
}
