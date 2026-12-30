/** Makes the files that go out of what is in the editor. */

import { discardVideo, discardVideos, fileOfVideo, isPhoneVideo, VideoEdit, videoFailure, type Media, type PhoneVideo, type VideoFacts } from "../../native/videoEdit";
import { readShot } from "../../native/shotCamera";
import { discardFrames, newItem, type PhotoItem, type StickerFrames } from "../../stores/photoSessionStore";
import { canShrink } from "../../utils/fileLimits";
import { begin, isUntouched, untouched, type Edit, type Size } from "../../utils/photoEdit";
import { finishPhoto, openPhoto } from "../../utils/photoFile";
import { planVideo, type VideoPlan } from "../../utils/videoPlan";
import { videoJob } from "../../utils/videoLayers";

/** The chat text for why it did not work; null when the user stopped it. */
export class NotFinished extends Error {
  readonly says: string | null;
  constructor(says: string | null, cause?: unknown) {
    super(says ?? "stopped", { cause });
    this.says = says;
  }
}

export type Finishing = {
  maxBytes: number;
  /** From 0 to 1 over all of them. */
  onPart: (part: number) => void;
  /** Asked before every step that the phone cannot be called back from. */
  isStopped: () => boolean;
  frames: StickerFrames;
};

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

function goOn({ isStopped }: Finishing) {
  if (isStopped()) throw new NotFinished(null);
}

async function finishVideo(video: PhoneVideo, facts: VideoFacts, edit: Edit, how: Finishing): Promise<File> {
  const { maxBytes } = how;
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
    const job = await videoJob(video, facts, edit, plan, how);
    // Until here the phone had nothing it could have stopped.
    goOn(how);
    const made = await VideoEdit.render(job);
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

/** One that the editor had not come to yet is opened now: only then it is known what has to be done to it. */
async function opened(item: PhotoItem): Promise<PhotoItem> {
  const { media } = item;
  if (item.size || item.isClosed) return item;
  try {
    if (!isPhoneVideo(media)) return canShrink(media.type) ? { ...item, size: await sizeOf(media) } : { ...item, isClosed: true };
    const facts = await VideoEdit.probe({ path: media.path, frames: 1, frameEdge: 120, posterEdge: 120 });
    const size = { width: facts.width, height: facts.height };
    return { ...item, facts, size, history: begin(untouched(size)) };
  } catch (err) {
    console.error("[finishItems] a file could not be opened, it goes out as it is:", err);
    return { ...item, isClosed: true };
  }
}

async function finishItem(from: PhotoItem, how: Finishing): Promise<File> {
  const item = await opened(from);
  goOn(how);
  const { media, size } = item;
  const edit = item.history?.now;
  if (isPhoneVideo(media)) {
    if (item.facts && edit) return finishVideo(media, item.facts, edit, how);
    if (media.size > how.maxBytes) throw new NotFinished("videoUnreadable");
    return fileOfVideo(media);
  }
  if (item.isClosed || !size) {
    if (media.size > how.maxBytes) throw new NotFinished(item.isVideo ? "videoUnreadable" : "photoFailed");
    return media;
  }
  const file = await finishPhoto(media, size, edit ?? untouched(size), how.maxBytes);
  if (!file) throw new NotFinished("photoFailed");
  return file;
}

/** In their order. Throws NotFinished. */
export async function finishItems(items: PhotoItem[], how: Finishing): Promise<File[]> {
  const { onPart, isStopped } = how;
  // A video takes long, a photo no time to speak of.
  const weights = items.map((item) => (item.isVideo ? 10 : 1));
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  let before = 0, weight = 0;
  const progress = items.some((item) => isPhoneVideo(item.media))
    ? await VideoEdit.addListener("videoProgress", ({ part }) => onPart((before + weight * part) / all)) : null;
  try {
    const files: File[] = [];
    for (const [index, item] of items.entries()) {
      goOn(how);
      weight = weights[index];
      files.push(await finishItem(item, how));
      before += weight;
      onPart(before / all);
    }
    goOn(how);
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

/** For places without the editor: what everyone can open, within the limit and without the place it was taken at. */
export async function finishMedia(media: Media[], how: Omit<Finishing, "frames">): Promise<File[]> {
  const frames: StickerFrames = new Map();
  try {
    return await finishItems(media.map(newItem), { ...how, frames });
  } finally {
    discardVideos(media);
    discardFrames(frames);
  }
}
