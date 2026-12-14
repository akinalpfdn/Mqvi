import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type Props = {
  name: string;
  onOpen: () => void;
} & ({ src: string; load?: never } | { src?: never; load: () => Promise<string | null> });

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

/** Inline phone controls. Encrypted recordings stay lazy, with the URL owned by EncryptedAttachment. */
export default function BubbleAudio({ name, src, load, onOpen }: Props) {
  const { t } = useTranslation("chat");
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  async function toggle() {
    const audio = player.current;
    if (!audio || loading) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    setLoading(true);
    setFailed(false);
    try {
      if (load && !audio.getAttribute("src")) {
        const url = await load();
        if (player.current !== audio) return;
        if (!url) {
          setFailed(true);
          return;
        }
        audio.src = url;
      }
      if (audio.error) audio.load();
      await audio.play();
    } catch {
      if (player.current === audio) setFailed(true);
    } finally {
      if (player.current === audio) setLoading(false);
    }
  }

  return (
    <div className="bubble-audio">
      <audio ref={player} src={src} preload="metadata"
        onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => { setElapsed(0); setPlaying(false); }}
        onDurationChange={({ currentTarget }) => setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)}
        onTimeUpdate={({ currentTarget }) => setElapsed(currentTarget.currentTime)}
        onError={() => { setPlaying(false); setFailed(true); }} />
      <button type="button" aria-label={t(playing ? "pauseAudio" : "playAudio")} disabled={loading} onClick={toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={playing ? "M5 4h5v16H5zm9 0h5v16h-5z" : "M6 3v18l15-9z"} />
        </svg>
      </button>
      <input type="range" aria-label={t("seekAudio")} min={0} max={duration || 1} step={0.1}
        value={elapsed} disabled={!duration}
        onChange={(event) => {
          if (player.current) player.current.currentTime = event.target.valueAsNumber;
        }} />
      <button type="button" aria-label={name} onClick={onOpen} disabled={loading}>
        {loading ? "…" : clock(elapsed || duration)}
      </button>
      {failed && <span role="alert">{t("audioFailed")}</span>}
    </div>
  );
}
