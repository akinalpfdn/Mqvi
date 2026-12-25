import { useLayoutEffect, useRef } from "react";
import { ChatsContext } from "./chatsContext";
import DesktopApp from "./desktop/DesktopApp";
import type { Camera } from "./story";
import { easeInOut } from "./useEntrances";
import type { Story } from "./useStory";

/** The size the app is drawn at. welcome-mobile.css has the same numbers. */
const SCREEN = { width: 1280, height: 800 };
/** Close enough to read on a small screen. A tablet needs no more. */
const CLOSEST = 1.4;

/** The part of the computer's screen each view fills the page with. A view without a height is held at an edge. */
const VIEWS: Record<Camera, { x: number; width: number; y?: number; height?: number; edge?: "top" | "bottom" }> = {
  whole: { x: -50, width: 1380, y: -330, height: 1260 },
  side: { x: 4, width: 262, edge: "top" },
  room: { x: 522, width: 440, y: 150, height: 640 },
  board: { x: 440, width: 460, y: 80, height: 600 },
  panels: { x: 236, width: 1064, y: -20, height: 840 },
  stream: { x: 384, width: 480, y: 0, height: 780 },
  chat: { x: 866, width: 360, edge: "bottom" },
};

/** On a wide page the words stand beside the whole computer instead of over it. */
const WHOLE_WIDE: (typeof VIEWS)[Camera] = { x: -1340, width: 2800, y: -90, height: 1040 };

type Pose = { scale: number; x: number; y: number };

function poseOf(camera: Camera, page: HTMLElement): Pose {
  const [across, down] = [page.clientWidth, page.clientHeight];
  const { x, width, y = 0, height, edge } = camera === "whole" && across > down ? WHOLE_WIDE : VIEWS[camera];
  const scale = Math.min(CLOSEST, across / width, height ? down / height : Infinity);
  return {
    scale,
    x: across / 2 - (x + width / 2) * scale,
    y: edge === "top" ? 0 : edge === "bottom" ? down - (SCREEN.height + 10) * scale : down / 2 - (y + (height ?? 0) / 2) * scale,
  };
}

/** The app on a computer, seen from a small screen: all of it first, then closer to where something happens. */
export default function Computer({ story }: { story: Story }) {
  const page = useRef<HTMLDivElement>(null);
  const machine = useRef<HTMLDivElement>(null);
  const { frame, before, head } = story;
  const camera = frame.camera ?? "whole";
  const last = before.camera ?? "whole";

  useLayoutEffect(() => {
    const node = page.current;
    if (!node) return;
    const move = () => {
      const share = camera === last ? 1 : easeInOut(Math.min(1, head.share / 0.95));
      const [from, to] = [poseOf(last, node), poseOf(camera, node)];
      const at = (key: keyof Pose) => from[key] + (to[key] - from[key]) * share;
      machine.current!.style.transform = `translate(${at("x")}px, ${at("y")}px) scale(${at("scale")})`;
    };
    const observer = new ResizeObserver(move);
    observer.observe(node);
    move();
    const stop = head.subscribe(move);
    return () => {
      stop();
      observer.disconnect();
    };
  }, [head, camera, last]);

  return (
    <div className="welcome-computer" ref={page} data-fold data-away={frame.layout === "phone"}>
      <div className="welcome-machine" ref={machine}>
        {/* From here it is only a picture: a conversation opened in it would be too small to read. */}
        <ChatsContext value={null}><div className="welcome-machine-screen"><DesktopApp story={story} /></div></ChatsContext>
        <div className="welcome-machine-base" />
      </div>
    </div>
  );
}
