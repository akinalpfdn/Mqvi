/** Opens pictures and videos for the editor. */

import { VideoEdit, type PhoneVideo, type VideoFacts } from "../../native/videoEdit";
import { fitWithin } from "../../utils/imageEncoding";
import type { Size } from "../../utils/photoEdit";
import { openPhoto } from "../../utils/photoFile";

/** Sharp on any phone's screen, and quick to draw while a finger moves. */
const SCREEN_EDGE = 2048;
export const THUMB_EDGE = 160;
/** What a video shows of itself: small frames along its length, and one to work on. */
const VIDEO_FRAMES = { frames: 10, frameEdge: 120, posterEdge: 1280 };

type Opened = { size: Size; thumb: string; source: HTMLCanvasElement | null; facts?: VideoFacts };

function shrink(source: ImageBitmap | HTMLImageElement, edge: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitWithin(source.width, source.height, edge, edge));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function openVideo(video: PhoneVideo, known: VideoFacts | undefined, forScreen: boolean): Promise<Opened> {
  const facts = known ?? await VideoEdit.probe({ path: video.path, ...VIDEO_FRAMES });
  const first = facts.poster ?? facts.frames[0];
  if (!first || !facts.width || !facts.height) throw new Error("a video without a picture");
  const poster = new Image();
  poster.src = `data:image/jpeg;base64,${first}`;
  await poster.decode();
  return {
    size: { width: facts.width, height: facts.height }, facts,
    thumb: shrink(poster, THUMB_EDGE).toDataURL("image/jpeg", 0.8), source: forScreen ? shrink(poster, SCREEN_EDGE) : null,
  };
}

export async function openPicture(file: File, forScreen: boolean): Promise<Opened> {
  const bitmap = await openPhoto(file);
  const opened = {
    size: { width: bitmap.width, height: bitmap.height },
    thumb: shrink(bitmap, THUMB_EDGE).toDataURL("image/jpeg", 0.8), source: forScreen ? shrink(bitmap, SCREEN_EDGE) : null,
  };
  bitmap.close();
  return opened;
}
