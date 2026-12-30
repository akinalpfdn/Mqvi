import { useEffect, useEffectEvent, type CSSProperties, type RefObject } from "react";
import { urlOfVideo, type PhoneVideo } from "../../native/videoEdit";
import { chain, pictureView, type Clip, type Edit, type Matrix, type Size } from "../../utils/photoEdit";

type Props = {
  ref: RefObject<HTMLVideoElement | null>;
  video: PhoneVideo;
  /** Shown until the first frame, and instead of a video that the page cannot play. */
  poster?: string;
  size: Size;
  edit: Edit;
  /** From the video's pixels to the stage, in CSS px. */
  view: Matrix;
  scale: number;
  clip: Clip;
  isPlaying: boolean;
  onPlaying: (isPlaying: boolean) => void;
  /** Where it is, in milliseconds, for each picture of the screen while it plays. */
  onTime: (ms: number) => void;
};

/** The video as it will be: turned, cut and mirrored by the same numbers, over and over the part that stays. */
export default function StageVideo({ ref, video, poster, size, edit, view, scale, clip, isPlaying, onPlaying, onTime }: Props) {
  const { startMs, endMs, isMuted } = clip;
  const tell = useEffectEvent(onTime);
  const stopped = useEffectEvent(() => onPlaying(false));

  useEffect(() => {
    const el = ref.current;
    if (!el || !isPlaying) return;
    let frame = 0;
    const inside = () => el.currentTime * 1000 >= startMs - 50 && el.currentTime * 1000 < endMs && !el.ended;
    const follow = () => {
      if (!inside()) el.currentTime = startMs / 1000;
      tell(el.currentTime * 1000);
      if (el.paused) void el.play().catch(() => stopped());
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      el.pause();
    };
  }, [ref, isPlaying, startMs, endMs]);

  // As large as it is shown: a 4K element made small would cost the phone all of its pixels.
  const own: Matrix = chain([1 / scale, 0, 0, 1 / scale, 0, 0], pictureView(edit.look, size, view));
  const style: CSSProperties = { width: size.width * scale, height: size.height * scale, transform: `matrix(${own.join()})` };
  return <video ref={ref} className="photo-video" style={style} src={urlOfVideo(video)} poster={poster && `data:image/jpeg;base64,${poster}`}
    muted={isMuted} playsInline preload="auto" disablePictureInPicture onError={() => onPlaying(false)} />;
}
