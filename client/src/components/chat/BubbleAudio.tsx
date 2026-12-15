import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatAttachment } from "../../hooks/useChatContext";
import type { EncryptedFileMeta } from "../../crypto/fileEncryption";
import VoiceWaveform from "./VoiceWaveform";
import { useVoiceWaveform } from "./useVoiceWaveform";

type Props = {
  attachment: ChatAttachment;
  onOpen: () => void;
} & ({ src: string; defer?: boolean; load?: never; fileMeta?: never }
  | { src?: never; defer?: never; load: () => Promise<string | null>; fileMeta: EncryptedFileMeta });

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

/** Phone and Electron share the player. EncryptedAttachment owns the lazy blob URL. */
export default function BubbleAudio({ attachment, fileMeta, src, defer, load, onOpen }: Props) {
  const { t } = useTranslation("chat");
  const container = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const [decrypted, setDecrypted] = useState<string>();
  const [nativeDuration, setNativeDuration] = useState<number>();
  const waveform = useVoiceWaveform(container, fileMeta ?? attachment, src ?? decrypted,
    fileMeta?.originalSize ?? attachment.file_size, nativeDuration, fileMeta?.waveform);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const duration = nativeDuration || (waveform?.durationMs ?? 0) / 1000;
  const position = Math.min(duration, elapsed);

  // A tap can precede the observer. Assigning the same src again would
  // restart playback, even when the URL hasn't changed.
  useEffect(() => {
    const audio = player.current;
    if (!defer && audio && src && audio.getAttribute("src") !== src) audio.src = src;
  }, [src, defer]);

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
      if (src && audio.getAttribute("src") !== src) audio.src = src;
      if (load && !audio.getAttribute("src")) {
        const url = await load();
        if (player.current !== audio) return;
        if (!url) {
          setFailed(true);
          return;
        }
        audio.src = url;
        setDecrypted(url);
        if (position) audio.currentTime = position;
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
    <div className="bubble-audio" ref={container}>
      <audio ref={player} preload="metadata"
        onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => { setElapsed(0); setPlaying(false); }}
        onEmptied={() => setNativeDuration(undefined)}
        onLoadedMetadata={({ currentTarget }) => setNativeDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)}
        onDurationChange={({ currentTarget }) => {
          if (Number.isFinite(currentTarget.duration)) setNativeDuration(currentTarget.duration);
        }}
        onTimeUpdate={({ currentTarget }) => setElapsed(currentTarget.currentTime)}
        onError={() => { setPlaying(false); setFailed(true); }} />
      <button className="bubble-audio-toggle" type="button" aria-label={t(playing ? "pauseAudio" : "playAudio")} disabled={loading} onClick={toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={playing ? "M5 4h5v16H5zm9 0h5v16h-5z" : "M6 3v18l15-9z"} />
        </svg>
      </button>
      <div className="bubble-audio-track">
        {waveform
          ? <VoiceWaveform peaks={waveform.peaks} progress={duration ? position / duration : 0} />
          : <span className="voice-wave-pending" aria-hidden="true" />}
        <input type="range" aria-label={t("seekAudio")} aria-valuetext={clock(position)}
          min={0} max={duration || 1} step={0.1} value={position} disabled={!duration || loading}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber;
            setElapsed(next);
            if (player.current?.getAttribute("src")) player.current.currentTime = next;
          }} />
      </div>
      <button type="button" className="bubble-audio-time" aria-label={fileMeta?.filename ?? attachment.filename}
        onClick={onOpen} disabled={loading}>
        {loading ? "…" : duration || elapsed ? clock(elapsed || Math.round(duration)) : "–:–"}
      </button>
      {failed && <span role="alert">{t("audioFailed")}</span>}
    </div>
  );
}
