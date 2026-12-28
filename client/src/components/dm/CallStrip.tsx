import "./CallStrip.css";

type CallStripProps = {
  title: string;
  detail: string;
  action: string;
  /** What the action does in full, when its label is short. */
  actionHint?: string;
  isVideo?: boolean;
  disabled?: boolean;
  onAction: () => void;
};

/** The running call above a DM or a group, with the one thing to do about it. */
export default function CallStrip({ title, detail, action, actionHint, isVideo, disabled, onAction }: CallStripProps) {
  return (
    <div className="call-strip">
      <span className="call-strip-icon" aria-hidden="true">
        <svg className="dm-call-icon" width={18} height={18} viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          {isVideo
            ? <path d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9.75a2.25 2.25 0 002.25-2.25V7.5a2.25 2.25 0 00-2.25-2.25H4.5A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z" />
            : <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6 19.79 19.79 0 01-3.07-8.67A2 2 0 014.11 2h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" />}
        </svg>
      </span>
      <span className="call-strip-text">
        <span className="call-strip-title">{title}</span>
        <span className="call-strip-detail">{detail}</span>
      </span>
      <button className="call-strip-btn" type="button" disabled={disabled} onClick={onAction}
        title={actionHint} aria-label={actionHint}>
        {action}
      </button>
    </div>
  );
}
