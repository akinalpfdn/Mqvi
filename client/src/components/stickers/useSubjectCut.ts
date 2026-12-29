import { useCallback, useEffect, useState } from "react";
import { findSubject, subjectCutterState, type Subject, type SubjectFailure } from "../../native/subjectCutter";
import type { Size } from "../../utils/stickerCut";

/** How often to ask whether the model has arrived. */
const DOWNLOAD_CHECK_MS = 3_000;

/** The automatic cut of one picture: asked for when it is first chosen, and kept while the screen is open. */
export function useSubjectCut(url: string, size: Size, isChosen: boolean) {
  const [isOffered, setIsOffered] = useState(false);
  const [outcome, setOutcome] = useState<Subject | SubjectFailure | null>(null);
  const { width, height } = size;

  useEffect(() => {
    let isOpen = true;
    void subjectCutterState().then((state) => { if (isOpen) setIsOffered(state !== "unsupported"); });
    return () => { isOpen = false; };
  }, []);

  useEffect(() => {
    if (!isChosen || outcome) return;
    let isWanted = true;
    void findSubject(url, { width, height }).then((result) => { if (isWanted) setOutcome(result); });
    return () => { isWanted = false; };
  }, [isChosen, outcome, url, width, height]);

  const retry = useCallback(() => setOutcome(null), []);

  // The model arrives by itself; the cut goes on from there.
  useEffect(() => {
    if (!isChosen || outcome !== "downloading") return;
    const timer = setInterval(() => {
      void subjectCutterState().then((state) => { if (state === "ready") retry(); });
    }, DOWNLOAD_CHECK_MS);
    return () => clearInterval(timer);
  }, [isChosen, outcome, retry]);

  const isFound = typeof outcome === "object" && outcome !== null;
  return { isOffered, subject: isFound ? outcome : null, failure: isFound ? null : outcome, retry };
}
