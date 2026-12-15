// Both glass cards follow one travelling edge in sidebar coordinates. Sample
// it once per toggle and let the browser interpolate matching Bézier paths.
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function sidebarWave(open: boolean, rail: number, panel: DOMRect, card: DOMRect): Keyframe[] {
  const { width, height } = card;
  const radius = Math.min(18, height / 4, rail / 2);
  const bottom = height - radius;
  const mid = height / 2;
  const step = (mid - radius) / 3;
  const position = (y: number) => clamp((card.top - panel.top + y) / Math.max(1, panel.height));

  return Array.from({ length: 31 }, (_, frame) => {
    const t = frame / 30;
    const phase = (y: number) => clamp((t - .29 * position(y)) / .71);
    function edge(y: number) {
      const p = clamp(phase(y) / .72);
      const progress = .5 - .5 * Math.cos(Math.PI * p);
      const reveal = open ? progress : 1 - progress;
      // Clear the rounded corners and shadow before the clip is removed.
      return rail + (width - rail) * reveal + 48 * clamp((reveal - .94) / .06);
    }

    const topX = edge(0);
    const midX = edge(mid);
    const bottomX = edge(height);
    const tangent = (edge(height * .75) - edge(height * .25)) / 3;
    const path = [
      `M -48 -48 H ${topX - radius} V 0 Q ${topX} 0 ${topX} ${radius}`,
      `C ${topX} ${radius + step} ${midX - tangent} ${mid - step} ${midX} ${mid}`,
      `C ${midX + tangent} ${mid + step} ${bottomX} ${bottom - step} ${bottomX} ${bottom}`,
      `Q ${bottomX} ${height} ${bottomX - radius} ${height} V ${height + 48} H -48 Z`,
    ].join(" ");
    const p = phase(mid);
    const spring = Math.sin(3 * Math.PI * p) * (1 - p);
    return {
      clipPath: `path("${path}")`,
      transform: `scaleX(${1 - .044 * spring})`,
      opacity: open ? clamp(p * 4) : clamp((.82 - p) * 4),
    };
  });
}
