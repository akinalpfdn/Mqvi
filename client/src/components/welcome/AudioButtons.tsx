import MediaToggleIcon from "../voice/controls/MediaToggleIcon";
import Chevron from "./Chevron";

/** The microphone and headphones of the user bar. */
export default function AudioButtons({ isMuted }: { isMuted: boolean }) {
  return (
    <>
      <div className="ub-ctrl-group">
        <button type="button" className={`ub-ctrl${isMuted ? " active" : ""}`}><MediaToggleIcon kind="mic" off={isMuted} /></button>
        <Chevron className="ub-chevron" />
      </div>
      <div className="ub-ctrl-group">
        <button type="button" className="ub-ctrl"><MediaToggleIcon kind="headphones" off={false} /></button>
        <Chevron className="ub-chevron" />
      </div>
    </>
  );
}
