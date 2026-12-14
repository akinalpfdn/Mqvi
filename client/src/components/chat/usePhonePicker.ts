import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useSheetPull } from "../../hooks/useSheetPull";
import { lastKeyboardInset } from "../../utils/keyboardSize";
import { chatLiftLayout } from "../../utils/chatLift";

type Panel = "emoji" | "attachments" | "gif";
type Picker = { panel: Panel; height?: number; animate: boolean; mode: "open" | "search" | "return" | "closing" };

function dismiss(p: Picker | null): Picker | null {
  return p?.mode === "open" ? { ...p, mode: "closing" } : null;
}

export function usePhonePicker(field: RefObject<HTMLTextAreaElement | null>, conversation: string | null) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const slot = useRef<HTMLDivElement>(null);
  const close = () => setPicker(null);
  const active = !!picker && !!conversation;
  const returning = active && picker.mode === "return";
  const closing = active && picker.mode === "closing";
  const { sheet } = useSheetPull(active && !closing && !returning, close);
  const back = useCallback(() => {
    setPicker((p) => p?.mode === "search" ? { ...p, mode: "open" } : dismiss(p));
  }, []);
  useBackHandler(back, active && !closing);

  useLayoutEffect(() => {
    if (!closing) return;
    const drawer = sheet.current;
    const spacer = slot.current;
    const height = spacer?.offsetHeight;
    const finish = () => setPicker((current) => current === picker ? null : current);
    if (!spacer || !height || !drawer?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finish();
      return;
    }

    // Expand the history once. Translate its visible layers back into place on
    // the same curve as the drawer, including a close halfway through entry.
    const layout = chatLiftLayout(spacer);
    const from = getComputedStyle(drawer).transform || "none";
    const timing: KeyframeAnimationOptions = { duration: 230, easing: "cubic-bezier(.38,.7,.125,1)", fill: "both" };
    spacer.style.display = "none";
    const slide = drawer.animate({ transform: [from, "translateY(100%)"] }, timing);
    const lifts: Animation[] = [];
    function lower(el: HTMLElement, distance: number) {
      if (distance > 0) lifts.push(el.animate({ translate: [`0 -${distance}px`, "0 0"] }, timing));
    }
    if (layout) {
      for (const layer of layout.layers) lower(layer, height);
      lower(layout.list, height - layout.gap);
      // When reading older messages, reveal the extra rows below the viewport
      // only as the composer moves out of their way.
      const hidden = Math.min(layout.gap, height);
      if (hidden) lifts.push(layout.list.animate({
        clipPath: [`inset(0 0 ${hidden}px)`, "inset(0)"],
      }, timing));
    } else {
      const composer = spacer.closest<HTMLElement>(".phone-composer");
      if (composer) lower(composer, height);
    }
    slide.onfinish = finish;
    slide.oncancel = finish;
    return () => {
      slide.onfinish = slide.oncancel = null;
      slide.cancel();
      for (const lift of lifts) lift.cancel();
      spacer.style.display = "";
    };
  }, [closing, picker, sheet]);

  useEffect(() => {
    if (!active || closing) return;
    function outside(e: MouseEvent) {
      if (e.target instanceof Node && sheet.current?.contains(e.target)) return;
      if (e.target instanceof Node && !field.current?.closest(".phone-composer")?.contains(e.target)) setPicker(dismiss);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") back();
    }
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", escape);
    window.addEventListener("orientationchange", close);
    return () => {
      document.removeEventListener("click", outside, true);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("orientationchange", close);
    };
  }, [active, closing, field, sheet, back]);

  useEffect(() => () => setPicker(null), [conversation]);

  // Keep reserving the slot until the rising keyboard has taken it over.
  // A hardware keyboard or interrupted animation may never send didShow.
  // The fallback limits silence, not total time from focus to the last frame.
  useLayoutEffect(() => {
    if (!returning) return;
    const root = document.documentElement;
    const finish = () => setPicker((current) => current === picker ? null : current);
    let timer: number;
    function progress() {
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 400);
    }
    function shown(e: Event) {
      const phase = (e as CustomEvent).detail.phase;
      if (phase === "didShow") finish();
      else if (phase === "willShow") progress();
    }
    function insetTransition(e: TransitionEvent) {
      if (e.target !== root || e.propertyName !== "--keyboard-inset") return;
      if (e.type === "transitionend" && parseFloat(root.style.getPropertyValue("--keyboard-inset")) > 0) finish();
      else progress();
    }
    progress();
    window.addEventListener("mqvikeyboard", shown);
    window.addEventListener("mqvikeyboardframe", progress);
    root.addEventListener("transitionrun", insetTransition);
    root.addEventListener("transitionend", insetTransition);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mqvikeyboard", shown);
      window.removeEventListener("mqvikeyboardframe", progress);
      root.removeEventListener("transitionrun", insetTransition);
      root.removeEventListener("transitionend", insetTransition);
    };
  }, [returning, picker]);

  function open(panel: Panel) {
    const root = document.documentElement;
    const inset = parseFloat(root.style.getPropertyValue("--keyboard-inset")) || 0;
    const height = picker?.height ?? lastKeyboardInset() ?? (inset || undefined);
    setPicker({ panel, height, animate: !picker && !inset && !root.classList.contains("keyboard-lifting"), mode: "open" });
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && (field.current === focused || picker?.mode === "search")) focused.blur();
  }

  function returnToKeyboard() {
    setPicker((p) => p && { ...p, mode: "return", animate: false });
  }

  function toggleSearch() {
    setPicker((p) => p && { ...p, mode: p.mode === "search" ? "open" : "search", animate: false });
  }

  return { sheet, slot, picker: active ? picker : null, closing, open, close, back, returnToKeyboard, toggleSearch };
}
