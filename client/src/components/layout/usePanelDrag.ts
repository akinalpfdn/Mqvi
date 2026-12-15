import { useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { useUIStore, type Tab } from "../../stores/uiStore";
import { calculateZone, type DropZone } from "./dropZone";
import { liftPanel, settlePanel } from "./panelPreview";

type Target = { host: HTMLElement; id: string; zone: DropZone | "bar" };

function targetAt(x: number, y: number, from: string, tabId: string, barBottom: number): Target | null {
  // Skip only the drag shield and floating preview. Other overlays still block drops.
  const hit = document.elementsFromPoint(x, y).find((el) =>
    el !== document.body && !el.closest(".panel-lifted"));
  const host = hit?.closest<HTMLElement>(".panel-host");
  const id = host?.dataset.panelId;
  const { panels } = useUIStore.getState();
  const source = panels[from];
  if (!host || !id || !panels[id] || !source?.tabs.some((item) => item.id === tabId)) return null;
  const zone = hit?.closest(".panel-tab-bar") ? "bar" : calculateZone(x, y, host.getBoundingClientRect());
  // The lifted surface takes its tab bar with it. Keep the original bar a no-op.
  if (id === from && (y <= barBottom || zone === "bar" || zone === "center" || source.tabs.length < 2)) return null;
  return { host, id, zone };
}

function drop(target: Target, from: string, tabId: string) {
  const { zone, id } = target;
  const { moveTab, splitPanel } = useUIStore.getState();
  // Resolve the real landing rectangle only after React has replaced empty panes.
  flushSync(() => {
    if (zone === "bar" || zone === "center") moveTab(from, id, tabId);
    else splitPanel(id, zone === "left" || zone === "right" ? "horizontal" : "vertical",
      tabId, zone === "left" || zone === "top" ? "before" : "after", from);
  });
  const { activePanelId, panels } = useUIStore.getState();
  if (panels[activePanelId]?.activeTabId !== tabId) return;
  const host = Array.from(document.querySelectorAll<HTMLElement>(".panel-host"))
    .find((item) => item.dataset.panelId === activePanelId);
  return host?.querySelector<HTMLElement>(":scope > .panel-surface");
}

export function usePanelDrag(panelId: string, enabled: boolean) {
  const cleanup = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useLayoutEffect(() => () => cleanup.current?.(), [enabled, panelId]);

  function begin(event: ReactPointerEvent<HTMLDivElement>, tab: Tab) {
    if (!enabled || event.button !== 0 || event.isPrimary === false ||
        (event.target as Element).closest("button")) return;
    cleanup.current?.();
    dragged.current = false;
    const button = event.currentTarget;
    const surface = button.closest<HTMLElement>(".panel-surface");
    if (!surface) return;
    const { clientX: startX, clientY: startY, pointerId } = event;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let preview: ReturnType<typeof liftPanel> | undefined;
    let unsubscribe: (() => void) | undefined;
    let highlight: HTMLElement | undefined;
    let active = false;
    let barBottom = 0;
    let frame = 0;
    let x = startX;
    let y = startY;

    function paint() {
      frame = 0;
      if (!preview) return;
      const target = targetAt(x, y, panelId, tab.id, barBottom);
      if (highlight && highlight !== target?.host) delete highlight.dataset.drop;
      highlight = target?.host;
      if (target && target.host.dataset.drop !== target.zone) target.host.dataset.drop = target.zone;
      preview.move(x, y);
    }

    function finish(commit: boolean, animate = true) {
      controller.abort();
      unsubscribe?.();
      cleanup.current = null;
      cancelAnimationFrame(frame);
      if (button.hasPointerCapture?.(pointerId)) button.releasePointerCapture(pointerId);
      if (!preview || !surface) return;
      const target = commit ? targetAt(x, y, panelId, tab.id, barBottom) : null;
      const bounds = preview.release();
      if (highlight) delete highlight.dataset.drop;
      preview = undefined;
      const destination = target ? drop(target, panelId, tab.id) : active ? surface : button;
      if (animate && destination?.isConnected) settlePanel(destination, bounds);
    }

    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId || !surface) return;
      x = e.clientX;
      y = e.clientY;
      if (!preview) {
        if (Math.hypot(x - startX, y - startY) < 6) return;
        const source = useUIStore.getState().panels[panelId];
        if (!source?.tabs.some((item) => item.id === tab.id)) return finish(false);
        active = source.activeTabId === tab.id;
        barBottom = button.closest(".panel-tab-bar")?.getBoundingClientRect().bottom ?? 0;
        dragged.current = true;
        button.setPointerCapture?.(pointerId);
        preview = liftPanel(surface, button, tab, active, x, y);
        // A remote close, account reset or shortcut can replace a view while
        // the pointer is still down. Never drag its replacement or stale text.
        unsubscribe = useUIStore.subscribe(({ panels }) => {
          const current = panels[panelId];
          if (!current || current.activeTabId !== source.activeTabId ||
              !current.tabs.some((item) => item.id === tab.id)) finish(false, false);
        });
      }
      if (!frame) frame = requestAnimationFrame(paint);
    }

    const cancel = () => finish(false);
    cleanup.current = () => finish(false, false);
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", (e) => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      finish(true);
    }, options);
    window.addEventListener("pointercancel", (e) => { if (e.pointerId === pointerId) cancel(); }, options);
    button.addEventListener("lostpointercapture", (e) => {
      if (e.target === button && "pointerId" in e && e.pointerId === pointerId) cancel();
    }, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("resize", cancel, options);
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !preview) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }, options);
  }

  function suppressClick(event: ReactMouseEvent) {
    if (!dragged.current) return false;
    dragged.current = false;
    event.stopPropagation();
    return true;
  }

  return { begin, suppressClick };
}
