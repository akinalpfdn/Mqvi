/** ShapeMenu — the ways to cut a picture as a dropdown, where there is no room to show them all. */

import { useEffect, useId, useRef, useState } from "react";
import { useBackHandler } from "../../hooks/useBackHandler";

export type ShapeOption<T extends string> = { value: T; label: string; icon: string };

function ShapeIcon({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
}

function ShapeMenu<T extends string>({ label, options, value, onChange }: {
  label: string; options: ShapeOption<T>[]; value: T; onChange: (value: T) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const chosen = options.find((option) => option.value === value) ?? options[0];
  useBackHandler(() => setIsOpen(false), isOpen);

  useEffect(() => {
    if (!isOpen) return;
    menu.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    const handlePress = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", handlePress, true);
    return () => document.removeEventListener("pointerdown", handlePress, true);
  }, [isOpen]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen) return;
    if (e.key === "Escape") {
      // Only the menu: the cutting screen listens for it as well.
      e.stopPropagation();
      setIsOpen(false);
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus();
  }

  return (
    <div ref={menu} className="sticker-shape-menu" onKeyDown={handleKeyDown}>
      <button type="button" className="sticker-shape-trigger" aria-haspopup="listbox" aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined} aria-label={`${label}: ${chosen.label}`} onClick={() => setIsOpen(!isOpen)}>
        <ShapeIcon d={chosen.icon} />
        <span>{chosen.label}</span>
        <svg className="sticker-shape-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {isOpen && (
        <div id={id} className="sticker-shape-list" role="listbox" aria-label={label}>
          {options.map((option) => (
            <button type="button" key={option.value} role="option" aria-selected={option.value === chosen.value}
              onClick={() => { setIsOpen(false); onChange(option.value); }}>
              <ShapeIcon d={option.icon} />
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default ShapeMenu;
