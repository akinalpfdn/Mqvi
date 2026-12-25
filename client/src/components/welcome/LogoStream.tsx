import { useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { easeInOut } from "./useEntrances";
import type { Story } from "./useStory";

const MARK = "M42 376 L146.4 153.5 Q163 117 179.4 153.7 L246 331 Q263 372 279 336 L357 158 Q377 118 392 157.4 L472 376";
const ANCHORS = [[42, 376], [146.4, 153.5], [179.4, 153.7], [246, 331], [279, 336], [357, 158], [392, 157.4], [472, 376]];
const TOOLS = ["M4 3l14 7-6 2-2 6z", "M12 3l3 7-3 11-3-11zM9 10h6", "M5 5h14v14H5z", "M5 19L19 5", "M6 5h12M12 5v14"];
const SIZES = [84, 52, 30];

/** Where the friend's pointer goes after the line: to its thickness, then to its colour. */
const FIELDS = [[1118, 262], [1190, 360]];
/** Where the mark stands on the drawing program's board. */
const ORIGIN = [286, 142];

/** What the friend streams: a drawing program with the Mqvi mark taking shape in it.
 *  `--drawn` counts the steps: 0 to 1 the line, to 2 its thickness, to 3 its colour. */
export default function LogoStream({ story }: { story: Story }) {
  const { t } = useTranslation("welcome");
  // The page can show the stream twice, and each needs paints of its own.
  const paint = useId();
  const node = useRef<SVGSVGElement>(null);
  const line = useRef<SVGPathElement>(null);
  const pointer = useRef<SVGGElement>(null);
  const { head } = story;
  const { design } = story.frame;
  const isDrawing = design !== story.before.design;

  useLayoutEffect(() => {
    const move = () => {
      const step = isDrawing ? easeInOut(Math.min(1, head.share / 0.9)) : 1;
      node.current?.style.setProperty("--drawn", `${Math.max(0, design - 1 + step)}`);
      const tip = tipOf(line.current, design === 1 ? step : Math.min(1, design));
      const from = design < 3 ? tip : FIELDS[0];
      const to = design < 2 ? tip : FIELDS[design - 2];
      const [x, y] = [0, 1].map((axis) => from[axis] + (to[axis] - from[axis]) * Math.min(1, step * 1.6));
      pointer.current?.setAttribute("transform", `translate(${x} ${y})`);
    };
    move();
    return isDrawing ? head.subscribe(move) : undefined;
  }, [head, design, isDrawing]);

  return (
    <svg className="logo-stream" ref={node} viewBox="0 0 1280 800">
      <defs>
        <linearGradient id={`${paint}mark`} gradientUnits="userSpaceOnUse" x1="40" y1="120" x2="470" y2="400">
          <stop offset="0" stopColor="#3ed3d6" /><stop offset=".5" stopColor="#0b8fb0" /><stop offset="1" stopColor="#35c3cc" />
        </linearGradient>
        <pattern id={`${paint}grid`} width="32" height="32" patternUnits="userSpaceOnUse">
          <path className="ls-grid" d="M32 0H0v32" />
        </pattern>
      </defs>

      <rect className="ls-desk" width="1280" height="800" />
      <rect className="ls-bar" width="1280" height="46" />
      <circle className="ls-red" cx="24" cy="23" r="7" />
      <circle className="ls-amber" cx="46" cy="23" r="7" />
      <circle className="ls-lime" cx="68" cy="23" r="7" />
      <rect className="ls-tab" x="104" y="8" width="190" height="38" rx="8" />
      <text className="ls-text" x="124" y="32">mqvi-logo.svg</text>
      <text className="ls-dim" x="1000" y="29" textAnchor="end">100%</text>

      <rect className="ls-side" y="46" width="60" height="754" />
      {TOOLS.map((d, index) => (
        <g key={d} transform={`translate(18 ${74 + index * 52})`}>
          {index === 1 && <rect className="ls-picked" x="-8" y="-8" width="40" height="40" rx="9" />}
          <path className="ls-tool" d={d} />
        </g>
      ))}

      <g transform="translate(262 118)">
        <rect className="ls-board" width="560" height="560" rx="4" />
        <rect width="560" height="560" fill={`url(#${paint}grid)`} />
        <g transform="translate(24 24)">
          <path className="ls-body" d={MARK} />
          <path className="ls-colour" d={MARK} stroke={`url(#${paint}mark)`} />
          <path className="ls-line" ref={line} d={MARK} pathLength="1" />
          <g className="ls-anchors">
            {ANCHORS.map(([x, y]) => <rect key={x} x={x - 6} y={y - 6} width="12" height="12" rx="2" />)}
          </g>
        </g>
      </g>
      <text className="ls-dim" x="262" y="104">mqvi · 512 × 512</text>
      <g className="ls-hand" ref={pointer}><path d="M0 0v22l6-5 4 9 5-2-4-9h8z" /></g>

      <rect className="ls-side" x="1020" y="46" width="260" height="754" />
      <text className="ls-head" x="1044" y="86">{t("logo.layers")}</text>
      {[t("logo.mark"), t("logo.grid")].map((name, index) => (
        <g key={name} transform={`translate(1034 ${102 + index * 42})`}>
          {!index && <rect className="ls-picked" width="232" height="36" rx="8" />}
          <rect className="ls-thumb" x="10" y="8" width="20" height="20" rx="4" />
          <text className="ls-text" x="42" y="24">{name}</text>
        </g>
      ))}
      <text className="ls-head" x="1044" y="230">{t("logo.stroke")}</text>
      <rect className="ls-field" x="1044" y="246" width="96" height="36" rx="8" />
      <text className="ls-text" x="1060" y="270">{design > 1 ? "62 px" : "2 px"}</text>
      <text className="ls-head" x="1044" y="328">{t("logo.fill")}</text>
      <rect className="ls-field" x="1044" y="344" width="212" height="36" rx="8" />
      <g className="ls-late">
        <rect x="1044" y="344" width="212" height="36" rx="8" fill={`url(#${paint}fill)`} />
        <linearGradient id={`${paint}fill`}><stop stopColor="#3ed3d6" /><stop offset=".5" stopColor="#0b8fb0" /><stop offset="1" stopColor="#35c3cc" /></linearGradient>
        {["#3ed3d6", "#0b8fb0", "#35c3cc"].map((colour, index) => (
          <g key={colour} transform={`translate(1044 ${402 + index * 34})`}>
            <rect width="20" height="20" rx="5" fill={colour} />
            <text className="ls-text" x="32" y="16">{colour}</text>
          </g>
        ))}
        <text className="ls-head" x="1044" y="556">{t("logo.preview")}</text>
        {SIZES.map((size, index) => (
          <g key={size} transform={`translate(${1044 + [0, 100, 168][index]} ${576 + 84 - size})`}>
            <rect className="ls-board" width={size} height={size} rx={size * 0.24} />
            <svg x={size * 0.14} y={size * 0.14} width={size * 0.72} height={size * 0.72} viewBox="0 0 512 512">
              <path d={MARK} fill="none" stroke={`url(#${paint}mark)`} strokeWidth="62" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </g>
        ))}
      </g>
    </svg>
  );
}

/** The end of the line drawn so far. */
function tipOf(line: SVGPathElement | null, share: number): number[] {
  const { x, y } = line?.getPointAtLength?.(line.getTotalLength() * share) ?? { x: 0, y: 0 };
  return [ORIGIN[0] + x, ORIGIN[1] + y];
}
