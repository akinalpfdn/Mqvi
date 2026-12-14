import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useServerStore } from "../../stores/serverStore";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";

function serverRows(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-server-row]"));
}

/** Save once on drop. Only measure rows during an actual reorder. */
export function useServerOrder() {
  const { t } = useTranslation("servers");
  const servers = useServerStore((s) => s.servers);
  const saving = useServerStore((s) => !!s.orderRequest);
  const before = useRef<Map<HTMLElement, number> | null>(null);
  useLayoutEffect(() => {
    if (!before.current) return;
    const positions = before.current;
    before.current = null;
    const offsets = Array.from(positions, ([el, top]) => ({ el, dy: top - el.getBoundingClientRect().top }));
    for (const { el, dy } of offsets) {
      if (dy && el.isConnected) el.animate?.({ translate: [`0 ${dy}px`, "0 0"] }, { duration: 210, easing: "ease-out" });
    }
  }, [servers]);

  function move(list: HTMLElement, from: number, to: number) {
    const store = useServerStore.getState();
    if (store.servers !== servers || store.orderRequest || from === to || !servers[from] || !servers[to]) return;
    const owner = useAuthStore.getState().user?.id;
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      before.current = new Map(serverRows(list).map((row) => [row, row.getBoundingClientRect().top]));
    }
    const next = [...servers];
    next.splice(to, 0, ...next.splice(from, 1));
    void store.reorderServers(next.map(({ id }, position) => ({ id, position }))).then((ok) => {
      if (!ok && owner === useAuthStore.getState().user?.id) {
        useToastStore.getState().addToast("error", t("reorderError"));
      }
    });
  }
  return { servers, saving, move };
}

type Drag = { pointer: number; update: (y: number) => void; end: (commit: boolean) => void };

export function useServerHandle(enabled: boolean) {
  const { servers, saving, move } = useServerOrder();
  const drag = useRef<Drag | null>(null);
  useLayoutEffect(() => {
    if (!enabled || saving) return;
    const cancel = () => drag.current?.end(false);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    return () => {
      cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
    };
  }, [servers, enabled, saving]);

  function start(e: PointerEvent<HTMLElement>, from: number) {
    const list = e.currentTarget.closest<HTMLElement>(".inbox-list");
    if (!list || drag.current || !enabled || saving || e.button !== 0 || !e.isPrimary) return;
    const rows = serverRows(list);
    if (rows.length !== servers.length || !rows[from]) return;
    const rects = rows.map((row) => row.getBoundingClientRect());
    const bounds = list.getBoundingClientRect();
    const origin = rects[from];
    const pointer = e.pointerId;
    const top = list.scrollTop;
    const startY = e.clientY;
    let y = startY;
    let to = from;
    let frame = 0;
    e.currentTarget.setPointerCapture(pointer);
    list.dataset.sorting = "";
    rows[from].dataset.held = "";

    const paint = () => {
      frame = 0;
      const scroll = y < bounds.top + 36 ? -7 : y > bounds.bottom - 36 ? 7 : 0;
      const previous = list.scrollTop;
      if (scroll) list.scrollTop += scroll;
      const offset = y - startY + list.scrollTop - top;
      const distance = Math.min(rects[rects.length - 1].top - origin.top, Math.max(rects[0].top - origin.top, offset));
      rows[from].style.translate = "0 " + distance + "px";
      const center = origin.top + distance + origin.height / 2;
      const target = rects.reduce((index, r, i) => center > r.top ? i : index, 0);
      if (target !== to) {
        to = target;
        rows.forEach((row, i) => {
          if (i === from) return;
          const shift = i < from && i >= to ? origin.height : i > from && i <= to ? -origin.height : 0;
          row.style.translate = shift ? "0 " + shift + "px" : "";
        });
      }
      if (previous !== list.scrollTop) frame = requestAnimationFrame(paint);
    };

    drag.current = {
      pointer,
      update(next) {
        y = next;
        if (!frame) frame = requestAnimationFrame(paint);
      },
      end(commit) {
        if (frame) cancelAnimationFrame(frame);
        if (commit && (y !== startY || list.scrollTop !== top)) {
          paint();
          if (frame) cancelAnimationFrame(frame);
          move(list, from, to);
        }
        drag.current = null;
        delete list.dataset.sorting;
        delete rows[from].dataset.held;
        for (const row of rows) row.style.translate = "";
      },
    };
  }

  return {
    saving,
    start,
    move,
    update(e: PointerEvent) {
      if (drag.current?.pointer === e.pointerId) drag.current.update(e.clientY);
    },
    finish(e: PointerEvent) {
      const active = drag.current;
      if (!active || active.pointer !== e.pointerId) return;
      if (e.type === "pointerup") active.update(e.clientY);
      active.end(e.type === "pointerup");
    },
    cancel() { drag.current?.end(false); },
  };
}
