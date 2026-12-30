import { useEffect, useRef } from "react";

type Props = { file: File; /** A still for the strip, or one to play. */ isThumb?: boolean };

/** A video that lies on the phone. */
export default function FileVideo({ file, isThumb = false }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    const url = URL.createObjectURL(file);
    // The fragment paints the first frame before anything plays.
    el.src = `${url}#t=0.1`;
    return () => {
      el.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return isThumb ? <video ref={video} preload="metadata" muted playsInline /> : <video ref={video} controls playsInline aria-label={file.name} />;
}
