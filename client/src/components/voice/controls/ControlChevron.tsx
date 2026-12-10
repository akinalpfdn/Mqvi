/**
 * ControlChevron — the small arrow next to a voice control that opens its options popup.
 */

import { forwardRef } from "react";
import { controlClass } from "./voiceControlClasses";

type ControlChevronProps = {
  className: string;
  isOpen: boolean;
  label: string;
  onClick: () => void;
};

const ControlChevron = forwardRef<HTMLButtonElement, ControlChevronProps>(function ControlChevron(
  { className, isOpen, label, onClick },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      className={controlClass(className, "active", isOpen)}
      onClick={onClick}
      aria-label={label}
      aria-expanded={isOpen}
      title={label}
    >
      <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor">
        {isOpen ? <path d="M2 7l3-4 3 4H2z" /> : <path d="M2 3l3 4 3-4H2z" />}
      </svg>
    </button>
  );
});

export default ControlChevron;
