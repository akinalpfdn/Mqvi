/** The small arrow beside a control that has options. */
export default function Chevron({ className }: { className: string }) {
  return (
    <button type="button" className={className}>
      <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor"><path d="M2 3l3 4 3-4H2z" /></svg>
    </button>
  );
}
