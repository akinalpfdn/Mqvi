import type { CSSProperties } from "react";
import type { LayoutNode } from "../../stores/uiStore";

// One containing block lets a view move between leaves without changing its React parent.
// Each distance is a percentage of the workspace plus the fixed divider allowance.
const divider = 4;
type Axis = { start: number; offset: number; share: number; extra: number };
type Box = { x: Axis; y: Axis };
const full: Axis = { start: 0, offset: 0, share: 100, extra: 0 };

function length(percent: number, pixels: number) {
  return pixels ? `calc(${percent}% + ${pixels}px)` : `${percent}%`;
}

function bounds({ x, y }: Box): CSSProperties {
  return {
    left: length(x.start, x.offset), width: length(x.share, x.extra),
    top: length(y.start, y.offset), height: length(y.share, y.extra),
  };
}

export function splitGeometry(root: LayoutNode) {
  const panes: { id: string; style: CSSProperties }[] = [];
  const handles: { path: number[]; horizontal: boolean; region: CSSProperties; style: CSSProperties }[] = [];

  function visit(node: LayoutNode, box: Box, path: number[]) {
    if (node.type === "leaf") {
      panes.push({ id: node.panelId, style: bounds(box) });
      return;
    }
    const horizontal = node.direction === "horizontal";
    const axis = horizontal ? "x" : "y";
    const { start, offset, share, extra } = box[axis];
    const available = extra - divider;
    const first = { start, offset, share: share * node.ratio, extra: available * node.ratio };
    const second = {
      start: start + first.share, offset: offset + first.extra + divider,
      share: share - first.share, extra: available - first.extra,
    };
    const edge = length(100 * node.ratio, -divider * node.ratio);
    handles.push({
      path, horizontal, region: bounds(box),
      style: horizontal ? { left: edge, width: divider } : { top: edge, height: divider },
    });
    visit(node.children[0], { ...box, [axis]: first }, [...path, 0]);
    visit(node.children[1], { ...box, [axis]: second }, [...path, 1]);
  }

  visit(root, { x: full, y: full }, []);
  return { panes, handles };
}
