import { useCallback, useContext, type ComponentPropsWithoutRef } from "react";
import { PhotoSources } from "./mediaContext";

type Props = ComponentPropsWithoutRef<"img"> & { mediaId: string };

export default function PhotoThumbnail({ mediaId, ...props }: Props) {
  const sources = useContext(PhotoSources);
  const register = useCallback((node: HTMLImageElement | null) => {
    if (!sources || !node) return;
    sources.set(mediaId, node);
    return () => {
      if (sources.get(mediaId) === node) sources.delete(mediaId);
    };
  }, [mediaId, sources]);
  return <img ref={register} {...props} />;
}
