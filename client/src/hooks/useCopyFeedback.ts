import { useEffect, useRef, useState } from "react";

/** Only acknowledge a successful write. A newer click supersedes an older result. */
export function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const latest = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    latest.current++;
    clearTimeout(timer.current);
  }, []);

  function beginCopy() {
    const ticket = ++latest.current;
    clearTimeout(timer.current);
    setCopied(false);
    return () => {
      if (ticket !== latest.current) return;
      setCopied(true);
      timer.current = window.setTimeout(() => setCopied(false), 1450);
    };
  }
  return { copied, beginCopy };
}
