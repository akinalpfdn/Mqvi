/**
 * An element's laid-out size, unaffected by CSS transforms. A popup that opens with a scale animation
 * (vpIn starts at scale(.9)) measures 90% of its size with getBoundingClientRect on mount, so a clamp to
 * the viewport built on that leaves a tenth of it off-screen.
 */
export function layoutSize(el: HTMLElement): { width: number; height: number } {
  return { width: el.offsetWidth, height: el.offsetHeight };
}
