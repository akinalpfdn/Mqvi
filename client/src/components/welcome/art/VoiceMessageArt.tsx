import VoiceWaveform from "../../chat/VoiceWaveform";

const PEAKS = Array.from({ length: 44 }, (_, index) => 14 + 78 * Math.abs(Math.sin(index * 0.9) * Math.cos(index * 0.23)));

/** A voice message, played halfway. */
export default function VoiceMessageArt() {
  return (
    <div className="bubble-audio">
      <button className="bubble-audio-toggle" type="button"><svg viewBox="0 0 24 24"><path d="M5 4h5v16H5zm9 0h5v16h-5z" /></svg></button>
      <div className="bubble-audio-track"><VoiceWaveform peaks={PEAKS} progress={0.45} /></div>
      <span className="bubble-audio-time">0:14</span>
    </div>
  );
}
