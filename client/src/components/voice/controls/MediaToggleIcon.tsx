import { useId } from "react";
import "./MediaToggleIcon.css";

const icons = {
  mic: "M12 1a4 4 0 0 0-4 4v6a4 4 0 0 0 8 0V5a4 4 0 0 0-4-4zM6 10a1 1 0 0 0-2 0 8 8 0 0 0 7 7.9V21H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A8 8 0 0 0 20 10a1 1 0 1 0-2 0 6 6 0 0 1-12 0z",
  headphones: "M3 12a9 9 0 0 1 18 0v5a4 4 0 0 1-4 4h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3v-1a7 7 0 0 0-14 0v1h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a4 4 0 0 1-4-4v-5z",
  camera: "M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z",
};

type Props = { kind: keyof typeof icons; off: boolean; size?: number };

export default function MediaToggleIcon({ kind, off, size = 20 }: Props) {
  const id = useId();
  // Cut a narrow gap around the stroke so it stays visible over a filled icon.
  const slash = <path className="media-slash" d="M3 3 21 21" pathLength="1" strokeLinecap="round" />;
  return (
    <svg className="media-toggle" data-off={off} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <mask id={id}>
        <rect width="24" height="24" />
        <g strokeWidth="5">{slash}</g>
      </mask>
      <path d={icons[kind]} fill="currentColor" mask={`url(#${id})`} />
      <g stroke="currentColor" strokeWidth="2">{slash}</g>
    </svg>
  );
}
