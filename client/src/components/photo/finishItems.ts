/** Makes the files that go out of what is in the editor. */

import { discardVideo, discardVideos, fileOfVideo, isPhoneVideo, VideoEdit, videoFailure, type Media, type PhoneVideo, type VideoFacts } from "../../native/videoEdit";
import { readShot } from "../../native/shotCamera";
import { inTurn, Stopped } from "../../native/videoTurns";
import { discardFrames, newItem, type PhotoItem, type StickerFrames } from "../../stores/photoSessionStore";
import { canShrink } from "../../utils/fileLimits";
import { begin, isUntouched, untouched, type Edit, type Size } from "../../utils/photoEdit";
import { finishPhoto, openPhoto, withoutPlace } from "../../utils/photoFile";
import { planVideo, type VideoPlan } from "../../utils/videoPlan";
import { videoJob } from "../../utils/videoLayers";

/** The chat text for why it did not work; null when the user stopped it. */
export class NotFinished extends Error {
  readonly says: string | null;
  /** The one that it was about. */
  itemId?: number;
  constructor(says: string | null, cause?: unknown) {
    super(says ?? "stopped", { cause });
    this.says = says;
  }
}

export type Finishing = {
  maxBytes: number;
  /** From 0 to 1 over all of them. */
  onPart: (part: number) => void;
  signal: AbortSignal;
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

/** Known of a video as soon as it was opened. */
export function isTooLong({ media, facts, history }: PhotoItem, maxBytes: number): boolean {
  if (!isPhoneVideo(media) || !facts || !history) return false;
  const outcome = outcomeOf(media, facts, history.now, maxBytes);
  return "plan" in outcome && !outcome.plan;
}

const mp4 = (name: string) => `${name.replace(/\.[^.]*$/, "")}.mp4`;

function goOn({ signal }: Finishing) {
  if (signal.aborted) throw new Stopped();
}

async function finishVideo(video: PhoneVideo, facts: VideoFacts, edit: Edit, how: Finishing): Promise<File> {
  const { maxBytes, signal, onPart } = how;
  const outcome = outcomeOf(video, facts, edit, maxBytes);
  if ("asIs" in outcome) {
    // Our own camera writes nothing about the place.
    if (video.from === "camera") return fileOfVideo(video);
    try {
      const copy = await inTurn(signal, onPart, () => VideoEdit.copy({ path: video.path }));
      if (copy.size <= maxBytes) return await readShot({ ...copy, name: mp4(video.name) });
      discardVideo({ ...video, ...copy, from: "row" });
    } catch (err) {
      if (signal.aborted || videoFailure(err) !== "failed") throw err;
      console.error("[photoEditor] a video could not be copied, it is written anew:", err);
    }
  }
  let tighter = 1;
  for (let round = 0; round < ROUNDS; round++) {
    const plan = planVideo(edit.look.crop, lengthOf(facts, edit), facts.hasSound && !edit.clip?.isMuted, maxBytes, tighter);
    if (!plan) break;
    const job = await videoJob(video, facts, edit, plan, how);
    const made = await inTurn(signal, onPart, () => VideoEdit.render(job));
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
    console.error("[finishItems] a file could not be opened, it goes out unchanged:", err);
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
    const file = await fileOfVideo(media);
    if (file.size > how.maxBytes) throw new NotFinished("videoUnreadable");
    return file;
  }
  if (item.isClosed || !size) {
    if (media.size > how.maxBytes) throw new NotFinished(item.isVideo ? "videoUnreadable" : "photoFailed");
    return withoutPlace(media);
  }
  const file = await finishPhoto(media, size, edit ?? untouched(size), how.maxBytes);
  if (!file) throw new NotFinished("photoFailed");
  return file;
}

/** In their order. Throws NotFinished when it is stopped, and what `onFailed` throws of one that cannot be made. */
async function finishEach(items: PhotoItem[], how: Finishing, onFailed: (err: NotFinished) => void): Promise<File[]> {
  const { onPart, signal } = how;
  // A video takes long, a photo no time to speak of.
  const weights = items.map((item) => (item.isVideo ? 10 : 1));
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  let before = 0;
  const files: File[] = [];
  for (const [index, item] of items.entries()) {
    const from = before, weight = weights[index];
    try {
      goOn(how);
      files.push(await finishItem(item, { ...how, onPart: (part) => onPart((from + weight * part) / all) }));
    } catch (err) {
      if (signal.aborted) throw new NotFinished(null, err);
      const isSaid = err instanceof NotFinished;
      if (!isSaid) console.error("[photoEditor] a file could not be finished:", err);
      const failed = isSaid ? err : new NotFinished(videoFailure(err) === "storage" ? "shotNoRoom" : item.isVideo ? "videoFailed" : "photoFailed", err);
      failed.itemId = item.id;
      onFailed(failed);
    }
    before += weight;
    onPart(before / all);
  }
  if (signal.aborted) throw new NotFinished(null);
  return files;
}

/** All of them, or NotFinished: the editor keeps what it has until every one is ready. */
export async function finishItems(items: PhotoItem[], how: Finishing): Promise<File[]> {
  const stop = (err: NotFinished) => { throw err; };
  // Each video is looked at before the first is made, which takes long.
  const known: PhotoItem[] = [];
  for (const item of items) known.push(item.isVideo && !how.signal.aborted ? await opened(item) : item);
  if (how.signal.aborted) stop(new NotFinished(null));
  const tooLong = known.find((item) => isTooLong(item, how.maxBytes));
  if (tooLong) stop(Object.assign(new NotFinished("videoTooLong"), { itemId: tooLong.id }));
  return finishEach(known, how, stop);
}

/**
 * For places without the editor: what everyone can open, within the limit and without the place it was taken at. One that
 * cannot be made does not hold up the others; `failed` has the chat texts of why.
 */
export async function finishMedia(media: Media[], how: Omit<Finishing, "frames">): Promise<{ files: File[]; failed: string[] }> {
  const frames: StickerFrames = new Map();
  const failed = new Set<string>();
  try {
    const files = await finishEach(media.map(newItem), { ...how, frames }, ({ says }) => { if (says) failed.add(says); });
    return { files, failed: [...failed] };
  } finally {
    discardVideos(media);
    discardFrames(frames);
  }
}
