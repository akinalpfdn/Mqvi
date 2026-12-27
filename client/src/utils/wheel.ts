/**
 * The arithmetic of a vertical wheel. A position counts options: 1.5 is halfway between the second and
 * the third. From three options up the wheel loops, and its position goes on past either end.
 */

/** How far a flick carries on, as the time its speed would last. */
const FLICK_MS = 90;
/** How much of a pull past the end of a wheel that does not loop is followed. */
const END_RESISTANCE = 0.3;

const loops = (count: number) => count >= 3;

/** The option at a whole position. */
export function wheelIndex(position: number, count: number): number {
  return ((position % count) + count) % count;
}

/** How many slots below the middle an option stands. */
export function wheelOffset(index: number, position: number, count: number): number {
  const distance = index - position;
  return loops(count) ? distance - count * Math.round(distance / count) : distance;
}

/** Where a pull to this position leaves the wheel. */
export function wheelPull(position: number, count: number): number {
  if (loops(count)) return position;
  const nearest = Math.min(Math.max(position, 0), count - 1);
  return nearest + (position - nearest) * END_RESISTANCE;
}

/** The whole position a released wheel comes to rest at; velocity is in options per millisecond. */
export function wheelRest(position: number, velocity: number, count: number): number {
  const rest = Math.round(position + velocity * FLICK_MS);
  if (!loops(count)) return Math.min(Math.max(rest, 0), count - 1);
  // Never past every option at once: the one it stops at would look picked at random.
  const near = Math.round(position);
  return Math.min(Math.max(rest, near - count + 1), near + count - 1);
}
