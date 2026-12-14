import { useCallback, useEffect, useState, type RefObject } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useSheetPull } from "../../hooks/useSheetPull";
import { lastKeyboardInset } from "../../utils/keyboardSize";

type Panel = "emoji" | "attachments" | "gif";
type Picker = { panel: Panel; height?: number; animate: boolean; mode: "open" | "search" | "return" };

export function usePhonePicker(field: RefObject<HTMLTextAreaElement | null>, conversation: string | null) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const returning = picker?.mode === "return";
  const close = () => setPicker(null);
  const active = !!picker && !!conversation;
  const { sheet } = useSheetPull(active, close);
  const back = useCallback(() => {
    setPicker((p) => p?.mode === "search" ? { ...p, mode: "open" } : null);
  }, []);
  useBackHandler(back, active);

  useEffect(() => {
    if (!active) return;
    function outside(e: MouseEvent) {
      if (e.target instanceof Node && sheet.current?.contains(e.target)) return;
      if (e.target instanceof Node && !field.current?.closest(".phone-composer")?.contains(e.target)) close();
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
  }, [active, field, sheet, back]);

  useEffect(() => () => setPicker(null), [conversation]);

  // Keep reserving the slot until the rising keyboard has taken it over.
  // A hardware keyboard or an interrupted animation may never send didShow.
  useEffect(() => {
    if (!returning) return;
    function shown(e: Event) {
      if ((e as CustomEvent).detail.phase === "didShow") close();
    }
    const timer = window.setTimeout(close, 400);
    window.addEventListener("mqvikeyboard", shown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mqvikeyboard", shown);
    };
  }, [returning]);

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

  return { sheet, picker: active ? picker : null, open, close, returnToKeyboard, toggleSearch };
}
