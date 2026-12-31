import { useEffect, useMemo, useRef } from "react";
import { layersOf, stampView, type Edit, type Matrix, type Size, type Stamp } from "../../utils/photoEdit";
import PhotoCanvas from "./PhotoCanvas";

type Props = { size: Size; edit: Edit; view: Matrix; width: number; height: number };

/** What lies on a video, layer by layer as the phone will draw it: stickers that move are pictures of their own. */
export default function LayerStack({ edit, ...canvas }: Props) {
  const layers = useMemo(() => layersOf(edit), [edit]);
  return layers.map((layer, i) => ("moving" in layer
    ? <MovingSticker key={layer.moving.id} stamp={layer.moving} view={canvas.view} />
    : <PhotoCanvas key={`still-${i}`} source={null} edit={layer.still} {...canvas} />));
}

function MovingSticker({ stamp, view }: { stamp: Stamp & { moving: Blob }; view: Matrix }) {
  const picture = useRef<HTMLImageElement>(null);
  const { moving } = stamp;
  useEffect(() => {
    const el = picture.current;
    if (!el) return;
    const url = URL.createObjectURL(moving);
    el.src = url;
    return () => {
      el.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [moving]);
  return <img ref={picture} className="photo-moving" alt="" draggable={false}
    style={{ width: stamp.width, height: stamp.height, transform: `matrix(${stampView(stamp, view).join()})` }} />;
}
