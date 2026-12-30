/** Shortens a video over a strip of its frames, and takes its sound away. */

import { useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { VideoFacts } from "../../native/videoEdit";
import type { Clip } from "../../utils/photoEdit";

type Props = {
  facts: VideoFacts;
  clip: Clip;
  /** What it will be like: length, quality and weight, or why it cannot go. */
  note: string;
  isTooLong: boolean;
  isPlaying: boolean;
  /** Moved while it plays, without drawing the bar anew. */
  playhead: RefObject<HTMLSpanElement | null>;
  onPlay: () => void;
  onChange: (clip: Clip) => void;
  /** Shows the frame a handle is on. */
  onScrub: (ms: number) => void;
};

type End = "startMs" | "endMs";
const ENDS: End[] = ["startMs", "endMs"];
/** The shortest that can be sent, and the step of the arrow keys. */
const LEAST_MS = 1000;
const KEY_MS = 250;

export default function TrimBar({ facts, clip, note, isTooLong, isPlaying, playhead, onPlay, onChange, onScrub }: Props) {
  const { t } = useTranslation("chat");
  const strip = useRef<HTMLDivElement>(null);
  /** The clip under the finger: one step to undo when it is let go. */
  const [held, setHeld] = useState<{ end: End; clip: Clip } | null>(null);
  const { durationMs } = facts;
  const shown = held?.clip ?? clip;
  const least = Math.min(LEAST_MS, durationMs);

  function moved(end: End, ms: number): Clip {
    const at = Math.round(end === "startMs" ? Math.max(0, Math.min(ms, shown.endMs - least)) : Math.min(durationMs, Math.max(ms, shown.startMs + least)));
    return { ...shown, [end]: at };
  }

  function handleMove(e: React.PointerEvent) {
    const area = strip.current?.getBoundingClientRect();
    if (!held || !area?.width) return;
    const next = moved(held.end, ((e.clientX - area.left) / area.width) * durationMs);
    setHeld({ end: held.end, clip: next });
    onScrub(next[held.end]);
  }

  function handleEnd() {
    if (!held) return;
    if (held.clip.startMs !== clip.startMs || held.clip.endMs !== clip.endMs) onChange(held.clip);
    setHeld(null);
  }

  function handleKey(e: React.KeyboardEvent, end: End) {
    const by = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -KEY_MS : e.key === "ArrowRight" || e.key === "ArrowUp" ? KEY_MS : 0;
    if (!by) return;
    e.preventDefault();
    const next = moved(end, clip[end] + by);
    onChange(next);
    onScrub(next[end]);
  }

  const part = (ms: number) => `${(ms / Math.max(1, durationMs)) * 100}%`;
  return (
    <div className="photo-trim">
      <div className="photo-trim-row">
        <button type="button" className="shot-btn" aria-label={t(isPlaying ? "videoPause" : "videoPlay")} title={t(isPlaying ? "videoPause" : "videoPlay")} onClick={onPlay}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={isPlaying ? "M9 5v14M15 5v14" : "M8 5l11 7-11 7z"} /></svg>
        </button>
        <div ref={strip} className="photo-frames" style={{ "--start": part(shown.startMs), "--end": part(shown.endMs) } as CSSProperties}
          onPointerMove={handleMove} onPointerUp={handleEnd} onPointerCancel={() => setHeld(null)}>
          <div className="photo-frames-row" aria-hidden="true">
            {facts.frames.map((frame, i) => <img key={i} src={`data:image/jpeg;base64,${frame}`} alt="" draggable={false} />)}
          </div>
          <span className="photo-kept" aria-hidden="true" />
          <span ref={playhead} className="photo-playhead" aria-hidden="true" />
          {ENDS.map((end) => (
            <span key={end} className="photo-trim-end" data-end={end} role="slider" tabIndex={0} aria-label={t(end === "startMs" ? "videoStart" : "videoEnd")}
              aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={shown[end]} aria-valuetext={t("videoSeconds", { seconds: (shown[end] / 1000).toFixed(1) })}
              onKeyDown={(e) => handleKey(e, end)}
              onPointerDown={(e) => {
                if (e.button !== 0 || held) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                setHeld({ end, clip });
                onScrub(clip[end]);
              }} />
          ))}
        </div>
        {facts.hasSound && (
          <button type="button" className="shot-btn" aria-pressed={clip.isMuted} aria-label={t("videoMute")} title={t("videoMute")}
            onClick={() => onChange({ ...clip, isMuted: !clip.isMuted })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={`M4 9v6h4l5 4V5L8 9z${clip.isMuted ? "M17 9l5 6M22 9l-5 6" : "M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12"}`} /></svg>
          </button>
        )}
      </div>
      <p className="photo-note" data-problem={isTooLong} role="status">{note}</p>
    </div>
  );
}
