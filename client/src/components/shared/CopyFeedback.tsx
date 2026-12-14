import type { ReactNode } from "react";
import "./CopyFeedback.css";

export function CopyFeedback({ copied, children }: { copied: boolean; children: ReactNode }) {
  return (
    <span className="copy-feedback" data-copied={copied}>
      <span>{children}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
        strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="m4 12 5 5L20 6" pathLength="1" />
      </svg>
    </span>
  );
}
