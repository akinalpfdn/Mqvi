import type { ReactNode } from "react";

/** An incoming message of the app. */
export default function InfoBubble({ isFirst, isLast, children }: { isFirst: boolean; isLast: boolean; children: ReactNode }) {
  return (
    <div data-side="in" data-joined={!isLast || undefined}>
      <div className={isFirst ? "msg first-of-group" : "msg grouped"}>
        <div className="msg-row"><div className="msg-body"><div className="msg-text">{children}</div></div></div>
      </div>
    </div>
  );
}
