/** Makes the files that go out of what is in the editor. */

import { discardVideo, discardVideos, fileOfVideo, isPhoneVideo, VideoEdit, videoFailure, type Media, type PhoneVideo, type VideoFacts } from "../../native/videoEdit";
import { readShot } from "../../native/shotCamera";
import { begin, isUntouched, untouched, type Edit, type Size } from "../../utils/photoEdit";
import { finishPhoto, openPhoto } from "../../utils/photoFile";
import { planVideo, type VideoPlan } from "../../utils/videoPlan";
import { videoJob } from "../../utils/videoLayers";
import type { PhotoItem } from "./usePhotoItems";

/** The chat text for why it did not work; null when the user stopped it. */
export class NotFinished extends Error {
  readonly says: string | null;
  constructor(says: string | null, cause?: unknown) {
    super(says ?? "stopped", { cause });
    this.says = says;
  }
}

/** Rounds until a video fits: an encoder that aims too high does so by little. */
const ROUNDS = 3;

const lengthOf = (facts: VideoFacts, edit: Edit) => (edit.clip ? edit.clip.endMs - edit.clip.startMs : facts.durationMs);

/** How a video will go out: as it is, written anew, or not at all because it is too long. */
export function outcomeOf(video: PhoneVideo, facts: VideoFacts, edit: Edit, maxBytes: number): { asIs: true } | { plan: VideoPlan | null } {
  const size = { width: facts.width, height: facts.height };
  if (isUntouched(edit, size) && facts.isPlain && video.size <= maxBytes) return { asIs: true };
  return { plan: planVideo(edit.look.crop, lengthOf(facts, edit), facts.hasSound && !edit.clip?.isMuted, maxBytes) };
}

const mp4 = (name: string) => `${name.replace(/\.[^.]*$/, "")}.mp4`;

async function finishVideo(video: PhoneVideo, facts: VideoFacts, edit: Edit, maxBytes: number): Promise<File> {
  const outcome = outcomeOf(video, facts, edit, maxBytes);
  if ("asIs" in outcome) {
    // Our own camera writes nothing about the place.
    if (video.from === "camera") return fileOfVideo(video);
    try {
      const copy = await VideoEdit.copy({ path: video.path });
      if (copy.size <= maxBytes) return await readShot({ ...copy, name: mp4(video.name) });
      discardVideo({ ...video, ...copy, from: "row" });
    } catch (err) {
      if (videoFailure(err) !== "failed") throw err;
      console.error("[photoEditor] a video could not be copied, it is written anew:", err);
    }
  }
  let tighter = 1;
  for (let round = 0; round < ROUNDS; round++) {
    const plan = planVideo(edit.look.crop, lengthOf(facts, edit), facts.hasSound && !edit.clip?.isMuted, maxBytes, tighter);
    if (!plan) break;
    const made = await VideoEdit.render(await videoJob(video, facts, edit, plan));
    if (made.size <= maxBytes) return readShot({ ...made, name: mp4(video.name) });
    discardVideo({ ...video, ...made, from: "row" });
    tighter *= Math.min(0.85, (maxBytes / made.size) * 0.95);
  }
  throw new NotFinished("videoTooLong");
}

async function sizeOf(file: File): Promise<Size> {
  const bitmap = await openPhoto(file);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

async function finishItem(item: PhotoItem, maxBytes: number): Promise<File> {
  const { media } = item;
  if (isPhoneVideo(media)) {
    if (item.facts && item.history) return finishVideo(media, item.facts, item.history.now, maxBytes);
    if (media.size > maxBytes) throw new NotFinished("videoUnreadable");
    return fileOfVideo(media);
  }
  if (item.isVideo || item.isClosed) return media;
  const size = item.size ?? await sizeOf(media);
  const file = await finishPhoto(media, size, item.history?.now ?? untouched(size), maxBytes);
  if (!file) throw new NotFinished("photoFailed");
  return file;
}

/** In their order. `onPart` goes from 0 to 1 over all of them. Throws NotFinished. */
export async function finishItems(items: PhotoItem[], maxBytes: number, onPart: (part: number) => void, isStopped: () => boolean): Promise<File[]> {
  // A video takes long, a photo no time to speak of.
  const weights = items.map((item) => (item.isVideo ? 10 : 1));
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  let before = 0, weight = 0;
  const progress = items.some((item) => isPhoneVideo(item.media))
    ? await VideoEdit.addListener("videoProgress", ({ part }) => onPart((before + weight * part) / all)) : null;
  try {
    const files: File[] = [];
    for (const [index, item] of items.entries()) {
      if (isStopped()) throw new NotFinished(null);
      weight = weights[index];
      files.push(await finishItem(item, maxBytes));
      before += weight;
      onPart(before / all);
    }
    if (isStopped()) throw new NotFinished(null);
    return files;
  } catch (err) {
    if (err instanceof NotFinished) throw err;
    const failure = videoFailure(err);
    if (failure === "cancelled" || isStopped()) throw new NotFinished(null, err);
    console.error("[photoEditor] a file could not be finished:", err);
    throw new NotFinished(failure === "storage" ? "shotNoRoom" : "photoFailed", err);
  } finally {
    void progress?.remove().catch(() => {});
  }
}

/** As the editor would have it before anything is done. What cannot be worked on goes out as it is. */
async function untouchedItem(media: Media, id: number): Promise<PhotoItem> {
  const item: PhotoItem = { id, media, isVideo: isPhoneVideo(media) || media.type.startsWith("video/"), size: null, history: null, thumb: "" };
  try {
    if (!isPhoneVideo(media)) {
      // Written anew, a GIF would stand still.
      if (!media.type.startsWith("image/") || media.type === "image/gif") return { ...item, isClosed: true };
      return { ...item, size: await sizeOf(media) };
    }
    const facts = await VideoEdit.probe({ path: media.path, frames: 1, frameEdge: 120, posterEdge: 120 });
    const size = { width: facts.width, height: facts.height };
    return { ...item, facts, size, history: begin(untouched(size)) };
  } catch (err) {
    console.error("[finishItems] a file could not be opened, it goes out as it is:", err);
    return { ...item, isClosed: true };
  }
}

/** For places without the editor: what everyone can open, within the limit and without the place it was taken at. */
export async function finishMedia(media: Media[], maxBytes: number, onPart: (part: number) => void, isStopped: () => boolean): Promise<File[]> {
  try {
    const items: PhotoItem[] = [];
    // One after another: a phone's photos opened together would not fit its memory.
    for (const [id, one] of media.entries()) items.push(await untouchedItem(one, id));
    return await finishItems(items, maxBytes, onPart, isStopped);
  } finally {
    discardVideos(media);
  }
}
