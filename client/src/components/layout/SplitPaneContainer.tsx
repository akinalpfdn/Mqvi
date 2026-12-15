import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useUIStore, type LayoutNode, type Panel } from "../../stores/uiStore";
import PanelView from "./PanelView";
import { splitGeometry } from "./splitGeometry";
import { useIsMobile } from "../../hooks/useMediaQuery";

type SplitPaneContainerProps = {
  node: LayoutNode;
  sendTyping: (channelId: string) => void;
  sendDMTyping: (dmChannelId: string) => void;
};

/** Finds the active panel in the layout tree, falls back to first leaf. */
function findActiveLeaf(node: LayoutNode, activePanelId: string): string {
  if (node.type === "leaf") return node.panelId;
  const left = findLeafContaining(node.children[0], activePanelId);
  if (left) return activePanelId;
  const right = findLeafContaining(node.children[1], activePanelId);
  if (right) return activePanelId;
  return firstLeaf(node);
}

function findLeafContaining(node: LayoutNode, panelId: string): boolean {
  if (node.type === "leaf") return node.panelId === panelId;
  return findLeafContaining(node.children[0], panelId) || findLeafContaining(node.children[1], panelId);
}

function firstLeaf(node: LayoutNode): string {
  if (node.type === "leaf") return node.panelId;
  return firstLeaf(node.children[0]);
}

function SplitPaneContainer(props: SplitPaneContainerProps) {
  const mobile = useIsMobile();
  const active = useUIStore((s) => mobile ? s.activePanelId : null);
  if (active !== null) {
    return <PanelView panelId={findActiveLeaf(props.node, active)}
      sendTyping={props.sendTyping} sendDMTyping={props.sendDMTyping} />;
  }
  return <DesktopPanes {...props} />;
}

const DesktopView = memo(PanelView);

type Surfaces = {
  panels: Record<string, Panel>;
  keys: Record<string, number>;
  next: number;
};

// Keep a mounted view with its visible tab on moves. An ordinary tab switch keeps
// the panel's existing surface (including the scroll position of its tab strip).
function matchSurfaces(panels: Record<string, Panel>, previous?: Surfaces): Surfaces {
  const keys: Record<string, number> = {};
  let next = previous?.next ?? 0;
  const available = new Map(Object.entries(previous?.keys ?? {}));
  const owners = new Map<string, string>();
  for (const panel of Object.values(previous?.panels ?? {})) {
    if (panel.activeTabId) owners.set(panel.activeTabId, panel.id);
  }
  for (const panel of Object.values(panels)) {
    const from = panel.activeTabId && owners.get(panel.activeTabId);
    if (!from) continue;
    const key = available.get(from);
    if (key === undefined) continue;
    keys[panel.id] = key;
    available.delete(from);
  }
  for (const id of Object.keys(panels)) keys[id] ??= available.get(id) ?? next++;
  return { panels, keys, next };
}

function DesktopPanes({ node, sendTyping, sendDMTyping }: SplitPaneContainerProps) {
  const panels = useUIStore((s) => s.panels);
  const [surfaces, setSurfaces] = useState(() => matchSurfaces(panels));
  const { panes, handles } = useMemo(() => splitGeometry(node), [node]);
  if (surfaces.panels !== panels) {
    setSurfaces(matchSurfaces(panels, surfaces));
    return null;
  }
  return (
    <div className="split-container">
      {panes.map(({ id, style }) => (
        <div className="split-slot" key={surfaces.keys[id]} style={style}>
          <DesktopView panelId={id} sendTyping={sendTyping} sendDMTyping={sendDMTyping} />
        </div>
      ))}
      {handles.map((handle) => (
        <SplitResizeHandle key={handle.path.join("-")} {...handle} />
      ))}
    </div>
  );
}

type ResizeHandleProps = ReturnType<typeof splitGeometry>["handles"][number];

function SplitResizeHandle({ horizontal, path, region, style }: ResizeHandleProps) {
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  function begin(event: React.MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    const options = { signal: controller.signal };
    document.addEventListener("mousemove", (e) => {
      const ratio = horizontal
        ? (e.clientX - rect.left) / rect.width
        : (e.clientY - rect.top) / rect.height;
      if (Number.isFinite(ratio)) useUIStore.getState().setSplitRatio(path, ratio);
    }, options);
    document.addEventListener("mouseup", () => controller.abort(), options);
    window.addEventListener("blur", () => controller.abort(), options);
  }

  return (
    <div className="split-region" style={region} onMouseDown={begin}>
      <div className={`split-handle ${horizontal ? "horizontal" : "vertical"}`} style={style}>
        <div className="split-handle-dot" />
      </div>
    </div>
  );
}

export default SplitPaneContainer;
