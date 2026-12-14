import { useMemo } from "react";

type Props = { peaks: number[]; progress?: number };

/** One path per layer keeps long conversation histories light. */
export default function VoiceWaveform({ peaks, progress }: Props) {
  const path = useMemo(() => peaks.map((peak, index) => {
    const height = Math.max(.25, peak * .13);
    return `M${index * 5 + 2.5} ${16 - height}v${height * 2}`;
  }).join(""), [peaks]);

  return (
    <svg className="voice-wave" viewBox={`0 0 ${peaks.length * 5} 32`} preserveAspectRatio="none" aria-hidden="true">
      <path d={path} />
      {progress !== undefined && (
        <path className="voice-wave-played" d={path} style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }} />
      )}
    </svg>
  );
}
