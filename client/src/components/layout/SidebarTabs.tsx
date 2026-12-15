import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { sidebarRoots, useNavigationBadges, type SidebarRoot } from "./sidebarNavigation";
import { reducedMotion, stretchNavigationPill, useNavigationBounce } from "./useNavigationMotion";
import "./SidebarTabs.css";

type SidebarTabsProps = {
  active: SidebarRoot;
  select: (index: number) => void;
  prefix: string;
};

export default function SidebarTabs({ active, select, prefix }: SidebarTabsProps) {
  const { t } = useTranslation("common");
  const { t: tServers } = useTranslation("servers");
  const labels = { chats: t("mobileChats"), servers: tServers("servers"), friends: t("friends") };
  const badges = useNavigationBadges();

  const index = sidebarRoots.findIndex(({ id }) => id === active);
  const activeIcon = useNavigationBounce(index);
  const pill = useRef<HTMLSpanElement>(null);
  const origin = useRef<{ bounds: DOMRect; index: number } | null>(null);

  function choose(next: number) {
    if (next === index) return;
    // Capture the visible position, including an unfinished transition.
    if (pill.current && !reducedMotion()) {
      origin.current = { bounds: pill.current.getBoundingClientRect(), index };
    }
    select(next);
  }

  useLayoutEffect(() => {
    const from = origin.current;
    origin.current = null;
    if (!from || !pill.current || reducedMotion()) return;
    const motion = stretchNavigationPill(pill.current, Math.abs(index - from.index), from.bounds);
    return () => motion?.cancel();
  }, [index]);

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = sidebarRoots.length;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + count - 1) % count; break;
      case "ArrowRight": next = (index + 1) % count; break;
      case "Home": next = 0; break;
      case "End": next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    const id = sidebarRoots[next].id;
    choose(next);
    document.getElementById(prefix + "-" + id)?.focus();
  }

  return (
    <div role="tablist" aria-label={t("mobileNavigation")} className="sidebar-tabs">
      {sidebarRoots.map(({ id, path, tour }, index) => {
        const selected = active === id;
        const count = badges[id];
        return (
          <button type="button" key={id} role="tab" id={prefix + "-" + id}
            aria-selected={selected} aria-controls={prefix + "-panel"}
            aria-label={labels[id]} aria-describedby={count ? prefix + "-count-" + id : undefined}
            data-tour={id === "friends" ? "friends-section" : tour}
            title={labels[id]} tabIndex={selected ? 0 : -1}
            onKeyDown={(event) => move(event, index)} onClick={() => choose(index)}>
            {selected && <span ref={pill} className="sidebar-tab-pill" aria-hidden="true" />}
            <svg ref={selected ? activeIcon : null} width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"
              fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d={path} />
            </svg>
            {selected && <span className="sidebar-tab-label">{labels[id]}</span>}
            {count > 0 && <span id={prefix + "-count-" + id} className="ch-tree-badge">{count > 99 ? "99+" : count}</span>}
          </button>
        );
      })}
    </div>
  );
}
