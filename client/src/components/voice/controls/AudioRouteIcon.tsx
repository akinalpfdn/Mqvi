import { useId } from "react";
import type { NativeAudioRoute } from "../../../utils/nativePlugins";
import "./MediaToggleIcon.css";

export type AudioRouteKind = NativeAudioRoute["devices"][number]["kind"];

const SHAPES: Record<AudioRouteKind, React.ReactNode> = {
  // An A inside turning arrows: the phone chooses. Not a speaker, which is a choice of its own.
  automatic: <><path d="M20.5 11a8.6 8.6 0 0 0-15-4.4L3.5 8.6M3.5 4v4.6h4.6M3.5 13a8.6 8.6 0 0 0 15 4.4l2-2M20.5 20v-4.6h-4.6" /><path d="m9.3 15 2.7-6.5 2.7 6.5M10.2 13h3.6" /></>,
  speaker: <><path d="M11 5 6 9H2v6h4l5 4z" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" /></>,
  earpiece: <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />,
  bluetooth: <path d="m6.5 6.5 11 11L12 23V1l5.5 5.5-11 11" />,
  // A plug and its cable. Headphones are the deafen button's.
  wired: <path d="M9 2v4M15 2v4M7 6h10v5a5 5 0 0 1-10 0zM12 16v2a4 4 0 0 0 4 4h4" />,
  other: <><path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1" /><path d="m12 15 5 6H7z" /></>,
};

/** `off` crosses it out, as the other call buttons' icons (MediaToggleIcon). */
export default function AudioRouteIcon({ kind, off = false }: { kind: AudioRouteKind; off?: boolean }) {
  const id = useId();
  const slash = <path className="media-slash" d="M3 3 21 21" pathLength="1" />;
  return (
    <svg className="route-icon media-toggle" data-off={off} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <mask id={id}>
        <rect width="24" height="24" stroke="none" />
        <g strokeWidth="6">{slash}</g>
      </mask>
      <g mask={`url(#${id})`}>{SHAPES[kind]}</g>
      {slash}
    </svg>
  );
}
