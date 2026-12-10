/**
 * BlurWarmup — on a phone, draws the drawer's blur once while the app is idle, so its first real
 * opening does not pay for it. Measured on a Galaxy S23: the first drawer opening held three
 * frames for ~125 ms each and later openings never did; the cost is the first draw of the blur,
 * not the blur itself. A 1px invisible element with the same backdrop filter takes that cost on
 * screen for a few frames shortly after start, then goes away.
 */

import { useEffect, useState } from "react";

const START_AFTER_MS = 1500;
const DRAW_FOR_MS = 400;

function BlurWarmup() {
  const [isDrawing, setIsDrawing] = useState(false);

  useEffect(() => {
    let stop = 0;
    const start = window.setTimeout(() => {
      setIsDrawing(true);
      stop = window.setTimeout(() => setIsDrawing(false), DRAW_FOR_MS);
    }, START_AFTER_MS);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(stop);
    };
  }, []);

  return isDrawing ? <div className="blur-warmup" aria-hidden="true" /> : null;
}

export default BlurWarmup;
