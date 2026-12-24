/** How the story plays by itself: when the page is where, for a visitor who does not scroll. */

import { ENTER_SHARE, type Frame, type LineId, type StoryPlan } from "./story";

/** How long a hundredth of the window's height takes. */
const PACE_MS = 45;
/** The visitor's own line is written at this speed. */
const TYPE_MS = 45;
/** A line that has come in stays still until it can be read. */
const READ_MS = { least: 700, letter: 35 };

export type Timeline = { end: number; positionAt: (time: number) => number; timeAt: (position: number) => number };
type Point = { time: number; position: number };

export function timelineOf({ frames, startOf, end }: StoryPlan, textOf: (id: LineId) => string): Timeline {
  const points: Point[] = [];
  let time = 0;
  frames.forEach((frame, index) => {
    const start = startOf(index);
    const length = (index + 1 < frames.length ? startOf(index + 1) : end) - start;
    const typing = frame.draft ? textOf(frame.draft).length * TYPE_MS : 0;
    const moving = Math.max(length * PACE_MS, typing);
    const line = newLine(frame, frames[index - 1]);
    const reading = line ? READ_MS.least + textOf(line).length * READ_MS.letter : 0;
    const settled = { time: time + moving * ENTER_SHARE, position: start + length * ENTER_SHARE };
    points.push({ time, position: start }, settled, { ...settled, time: settled.time + reading });
    time += moving + reading;
  });
  points.push({ time, position: end });
  return {
    end: time,
    positionAt: (at) => between(points, "time", "position", at),
    // Where a line waits to be read, the wait is over: the visitor has just stood there.
    timeAt: (position) => between(points, "position", "time", position),
  };
}

function newLine(frame: Frame, before: Frame | undefined): LineId | null {
  for (const list of ["lines", "roomLines"] as const) {
    if (before && frame[list].length > before[list].length) return frame[list][frame[list].length - 1].id;
  }
  return null;
}

function between(points: Point[], from: keyof Point, to: keyof Point, value: number): number {
  let index = points.length - 1;
  while (index > 0 && points[index][from] > value) index--;
  const here = points[index];
  const next = points[index + 1];
  if (!next) return here[to];
  const share = Math.max(0, value - here[from]) / (next[from] - here[from]);
  return here[to] + (next[to] - here[to]) * share;
}
