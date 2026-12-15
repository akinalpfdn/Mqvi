import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useChatContext, type ChatContextValue } from "../../hooks/useChatContext";
import { BackPriority } from "../../utils/backStack";
import { useBackHandler } from "../../hooks/useBackHandler";

type Jump = { id: string; status: "loading" | "more" | "missing" | "failed" | "found"; pages: number; before?: string };
type Position = { row?: HTMLElement; offset: number; top: number };
type View = {
  enabled: boolean;
  list: RefObject<HTMLDivElement | null>;
  sticky: RefObject<boolean>;
  previousTop: RefObject<number>;
  loadOlder: ChatContextValue["fetchOlderMessages"];
};

function position(list: HTMLElement): Position {
  const top = list.scrollTop;
  const row = Array.from(list.querySelectorAll<HTMLElement>(".bubble-stack > [id]"))
    .find((el) => el.offsetTop + el.offsetHeight > top);
  return { row, offset: (row?.offsetTop ?? 0) - top, top };
}

// Keep one way back to the original reading position across a chain of quotes.
export function usePhoneReading({ enabled, list, sticky, previousTop, loadOlder }: View) {
  const { t } = useTranslation("chat");
  const { mode, messages, hasMore, isLoading, isLoadingMore, scrollToMessageId, setScrollToMessageId } = useChatContext();
  const origin = useRef<Position | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  const [away, setAway] = useState(false);
  const [count, setCount] = useState(0);
  const inFlight = useRef<Jump | null>(null);
  useLayoutEffect(() => () => { inFlight.current = null; }, []);

  const measure = useCallback((el: HTMLElement) => {
    const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
    setAway(distance >= 20);
    if (distance < 20) setCount(0);
  }, []);
  const incoming = useCallback((n: number) => {
    if (n && !sticky.current) setCount((value) => value + n);
  }, [sticky]);

  function move(top: number) {
    const el = list.current;
    if (!el) return;
    el.scrollTop = Math.max(0, top);
    previousTop.current = el.scrollTop;
    sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20;
    measure(el);
  }

  function finish(latest: boolean) {
    const el = list.current;
    const saved = origin.current;
    origin.current = null;
    setJump(null);
    if (!el) return;
    if (latest) move(el.scrollHeight);
    else if (saved) move(saved.row && el.contains(saved.row) ? saved.row.offsetTop - saved.offset : saved.top);
  }
  // A reading shortcut must not block swipe-to-reply or long press on the target.
  useBackHandler(() => finish(false), enabled && !!jump, mode === "voice" ? BackPriority.VoiceChat : BackPriority.Page);

  const start = useEffectEvent((id: string) => {
    if (!list.current) return;
    origin.current ??= position(list.current);
    sticky.current = false;
    setJump({ id, status: "loading", pages: 0 });
    setScrollToMessageId(null);
  });
  useLayoutEffect(() => {
    if (enabled && scrollToMessageId && !isLoading) start(scrollToMessageId);
  }, [enabled, scrollToMessageId, isLoading]);

  const advance = useEffectEvent((request: Jump) => {
    const el = list.current;
    if (!el || inFlight.current === request) return;
    const row = document.getElementById("msg-" + request.id);
    if (row && el.contains(row)) {
      move(row.offsetTop - (el.clientHeight - row.offsetHeight) / 2);
      setJump({ ...request, status: "found" });
      return;
    }
    const before = messages[0]?.id;
    // No progress, no more history or a hidden target. Never auto-reveal blocked authors.
    if (!hasMore || !before || before === request.before || messages.some((m) => m.id === request.id)) {
      setJump({ ...request, status: "missing" });
      return;
    }
    if (request.pages >= 5) {
      setJump({ ...request, status: "more" });
      return;
    }
    inFlight.current = request;
    const complete = (failed: boolean) => {
      if (inFlight.current !== request) return;
      inFlight.current = null;
      setJump((current) => current !== request ? current : {
        ...request, pages: request.pages + 1, before, status: failed ? "failed" : "loading",
      });
    };
    loadOlder().then((result) => complete(result === "failed"), () => complete(true));
  });
  // Run after the list has compensated for the newly prepended page.
  useEffect(() => {
    if (enabled && jump?.status === "loading" && !isLoading && !isLoadingMore) advance(jump);
  }, [enabled, jump, isLoading, isLoadingMore]);

  useEffect(() => {
    if (jump?.status !== "found") return;
    const el = document.getElementById("msg-" + jump.id);
    if (!el) return;
    el.classList.add("msg-highlight");
    const timer = setTimeout(() => el.classList.remove("msg-highlight"), 2000);
    return () => { clearTimeout(timer); el.classList.remove("msg-highlight"); };
  }, [jump]);

  const controls = enabled && (
    <>
      {jump && <div className="phone-reading-return">
        {jump.status === "loading" && <span role="status">{t("searching")}</span>}
        {jump.status === "missing" && <span role="status">{t("messageUnavailable")}</span>}
        {jump.status === "failed" && <span role="status">{t("historyLoadFailed")}</span>}
        {jump.status === "more" && <button onClick={() => setJump({ id: jump.id, status: "loading", pages: 0 })}>
          {t("searchOlder")}
        </button>}
        <button onClick={() => finish(false)}>
          {jump.status === "loading" ? t("common:cancel") : t("returnToPosition")}
        </button>
      </div>}
      {away && <button className="phone-jump-latest" onClick={() => finish(true)}
        aria-label={count ? t("newMessagesBelow", { count }) : t("jumpToLatest")}>
        <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 10 6 6 6-6" /></svg>
        {count > 0 && <span>{count > 99 ? "99+" : count}</span>}
      </button>}
    </>
  );
  return { measure, incoming, controls, navigating: !!jump && jump.status !== "found" };
}
