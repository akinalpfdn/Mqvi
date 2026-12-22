import { createContext, type CSSProperties } from "react";
import type { DropZone } from "../layout/dropZone";
import type { MediaDrop } from "./useMediaDrag";
import type { SplitDirection } from "./useSplitDirection";

// null is the camera pane. A participant can share and publish a camera with the same ID.
export type Slot = string | null;

export const ShareLayoutContext = createContext<{
  areas?: Map<Slot, string>;
  onCameraDrop?: MediaDrop;
}>({});

export function moveSlot(slots: Slot[], source: Slot, target: Slot, zone: DropZone) {
  if (zone === "center") return slots.map((slot) => slot === source ? target : slot === target ? source : slot);
  return [source, ...slots.filter((slot) => slot !== source)];
}

/** One full side and a stack on the other. Both DOM trees use the same grid tracks so the
 * native share clip keeps a box, and moving a feed never detaches a video element. */
export function mixedMediaLayout(slots: Slot[], direction: SplitDirection, reversed: boolean) {
  const vertical = direction === "vertical";
  const stack = reversed ? 1 : 3;
  const area = (main: number, cross: number, end: number) => vertical
    ? `${main} / ${cross} / ${main + 1} / ${end}`
    : `${cross} / ${main} / ${end} / ${main + 1}`;
  const areas = new Map<Slot, string>();
  const trio = slots.length === 3;
  slots.forEach((slot, index) => {
    const start = trio ? 2 * index - 1 : index;
    areas.set(slot, index === 0 ? area(4 - stack, 1, -1) : area(stack, start, start + 1));
  });
  const style: CSSProperties & Record<`--${string}`, string | undefined> = {
    "--camera-area": areas.get(null),
    "--main-handle": area(2, 1, -1),
    "--stack-handle": area(stack, 2, 3),
    "--stack-tracks": trio ? "var(--stack-split)" : `repeat(${slots.length - 1}, minmax(0, 1fr))`,
  };
  return { areas, style };
}
