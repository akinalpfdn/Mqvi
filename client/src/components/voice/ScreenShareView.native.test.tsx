/**
 * In native voice the page's LiveKit room never connects, so watching a share showed nothing: the
 * panels came from its (empty) tracks. They come from the native room's published shares now, and
 * the native room draws each one into the box its panel lays out.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  setLayout: vi.fn<(layout: { shares: Record<string, unknown>; cornerRadius: number;
    holes: { x: number; y: number; width: number; height: number }[] }) => Promise<void>>().mockResolvedValue(undefined),
  hide: vi.fn(async () => {}),
  stats: vi.fn<(userId: string) => Promise<null>>().mockResolvedValue(null),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@livekit/components-react", () => ({
  useTracks: () => [],
  isTrackReference: () => true,
  VideoTrack: () => <video />,
}));
vi.mock("../../hooks/useCinemaMode", async () => {
  const { useState } = await import("react");
  return {
    useCinemaMode: () => {
      const [isCinema, setCinema] = useState(false);
      return { isCinema, enter: () => setCinema(true), exit: () => setCinema(false) };
    },
  };
});
vi.mock("../../hooks/useMediaQuery", () => ({ useIsTouch: () => true }));
vi.mock("../../utils/nativePlugins", () => ({
  usesNativeVoice: () => true,
  nativeVoiceSetScreenShareLayout: h.setLayout,
  nativeVoiceHideScreenShares: h.hide,
  nativeVoiceScreenShareStats: h.stats,
}));

import { useState } from "react";
import ShareCameraStage from "./ShareCameraStage";
import ScreenShareView from "./ScreenShareView";
import { useVoiceStore } from "../../stores/voiceStore";

const bob = { userId: "bob", identity: "bob_ss", trackName: "screen" };
const carol = { userId: "carol", identity: "carol", trackName: "screen" };

function lastLayout() {
  return h.setLayout.mock.lastCall?.[0];
}

async function frames() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

beforeEach(() => {
  h.setLayout.mockClear();
  h.hide.mockClear();
  h.stats.mockClear();
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    voiceStates: {
      vc: [
        { user_id: "bob", username: "bob", display_name: "Bob", is_streaming: true } as never,
        { user_id: "carol", username: "carol", display_name: "", is_streaming: true } as never,
      ],
    },
    nativeScreenShares: [bob, carol],
    watchingScreenShares: { bob: true },
    streamStatsMode: "none",
  });
});

describe("watching screen shares in native voice", () => {
  it("reports the rendered shares rather than the watch intent", () => {
    const changed = vi.fn();
    render(<ScreenShareView onSharesChange={changed} />);
    expect(changed).toHaveBeenLastCalledWith(["bob"]);
    act(() => useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } }));
    expect(changed).toHaveBeenLastCalledWith(["bob", "carol"]);
    act(() => useVoiceStore.setState({ nativeScreenShares: [carol] }));
    expect(changed).toHaveBeenLastCalledWith(["carol"]);
    act(() => useVoiceStore.setState({ nativeScreenShares: [] }));
    expect(changed).toHaveBeenLastCalledWith([]);
  });

  it("should show a panel for each watched share, named from the voice state", () => {
    render(<ScreenShareView />);

    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText("carol")).not.toBeInTheDocument();
  });

  it("should lay out a box for the native view instead of a video element", async () => {
    const { container } = render(<ScreenShareView />);
    await frames();

    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(".screen-share-native-box")).not.toBeNull();
    expect(Object.keys(lastLayout()?.shares ?? {})).toEqual(["bob"]);
  });

  it("exposes only the drag label and outline over native video and clears them on cancel", async () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
    const { container } = render(
      <ShareCameraStage shareIds={["bob", "carol"]} share={<ScreenShareView />} cameraIds={[]}
        expanded={false} onSwap={vi.fn()} dragKey="two">{null}</ShareCameraStage>
    );
    const [first, second] = container.querySelectorAll(".screen-share-native-box");
    const target = first.closest<HTMLElement>("[data-share-id]")!;
    const view = container.querySelector(".screen-share-view")!;
    vi.spyOn(container.querySelector(".share-camera-stage")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 800));
    vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 800));
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => first });
    const layersAt = (x: number, y: number) => lastLayout()?.holes.filter((r) =>
      x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height).length;
    try {
      fireEvent.pointerDown(second, { isPrimary: true, pointerId: 8, button: 0, clientX: 200, clientY: 500 });
      fireEvent.pointerMove(window, { pointerId: 8, clientX: 40, clientY: 200 });
      const label = document.querySelector(".media-drag-label")!;
      const position = vi.spyOn(label, "getBoundingClientRect").mockReturnValue(new DOMRect(14, 180, 80, 30));
      const outline = target.querySelector<HTMLElement>(".media-drop-outline")!;
      outline.style.borderWidth = "2px";
      vi.spyOn(outline, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 400));
      await frames();
      expect(layersAt(40, 190)).toBe(1);
      expect(layersAt(199, 100)).toBe(1);
      expect(layersAt(120, 100)).toBe(0);
      position.mockReturnValue(new DOMRect(160, 180, 80, 30));
      await frames();
      expect(layersAt(40, 190)).toBe(0);
      expect(layersAt(199, 190)).toBe(1);
      expect(layersAt(215, 190)).toBe(1);
      fireEvent.pointerCancel(window, { pointerId: 8 });
      await frames();
      expect(lastLayout()?.holes).toEqual([]);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("places the second share on the left without replacing native boxes", () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
    const { container } = render(
      <ShareCameraStage shareIds={["bob", "carol"]} share={<ScreenShareView />} cameraIds={[]}
        expanded={false} onSwap={vi.fn()} dragKey="two">{null}</ShareCameraStage>
    );
    const [first, second] = container.querySelectorAll(".screen-share-native-box");
    const target = first.closest<HTMLElement>("[data-share-id]")!;
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => first });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    try {
      fireEvent.pointerDown(second, { isPrimary: true, pointerId: 8, button: 0, clientX: 200, clientY: 500 });
      fireEvent.pointerMove(window, { pointerId: 8, clientX: 40, clientY: 200 });
      expect(target.dataset.mediaDrop).toBe("left");
      fireEvent.pointerUp(window, { pointerId: 8, clientX: 40, clientY: 200 });
      expect(container.querySelector(".share-camera-stage[data-split=horizontal]")).toBeTruthy();
      expect(second.closest<HTMLElement>(".screen-share-pane")?.style.getPropertyValue("--media-x")).toBe("0");
      expect(first.closest<HTMLElement>(".screen-share-pane")?.style.getPropertyValue("--media-x")).toBe("0.5");
      expect(container.querySelector(".screen-share-native-box")).toBe(first);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("drags either share across the camera strip and swaps all three slots without remounting", () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
    function Room() {
      const [focused, focus] = useState<string | null>(null);
      const [ids, change] = useState<string[]>([]);
      return (
        <ShareCameraStage shareIds={ids} share={<ScreenShareView onSharesChange={change} />}
          cameraIds={["bob"]} expanded={!!focused} onSwap={vi.fn()} dragKey={JSON.stringify([ids, focused])}
          onToggle={() => focus(focused ? null : "bob")}>
          <div className={focused ? "voice-camera-focus" : "voice-grid-strip"} data-camera-id="bob" />
        </ShareCameraStage>
      );
    }
    const { container } = render(<Room />);
    const stage = container.querySelector<HTMLElement>(".share-camera-stage")!;
    const [first, second] = container.querySelectorAll<HTMLElement>("[data-share-id]");
    const camera = container.querySelector<HTMLElement>("[data-camera-id]")!;
    const area = (el: HTMLElement) => el.closest<HTMLElement>(".screen-share-pane")!.style.cssText;
    const drag = (from: HTMLElement, to: HTMLElement, y = 200) => {
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => to });
      vi.spyOn(to, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
      fireEvent.pointerDown(from, { isPrimary: true, pointerId: 9, button: 0, clientX: 500, clientY: 300 });
      fireEvent.pointerMove(window, { pointerId: 9, clientX: 200, clientY: y });
      fireEvent.pointerUp(window, { pointerId: 9, clientX: 200, clientY: y });
    };
    try {
      expect(stage.querySelectorAll(".screen-share-resize")).toHaveLength(1);
      drag(second, camera);
      expect(stage.dataset.split).toBe("horizontal");
      expect(stage.querySelectorAll(".screen-share-resize")).toHaveLength(2);
      const large = area(second);
      const small = area(first);
      expect(large).not.toBe(small);
      drag(camera, second);
      expect(area(second)).not.toBe(large);
      expect(area(first)).toBe(small);
      drag(second, first);
      expect(area(second)).toBe(small);
      drag(first, camera, 380);
      expect(stage.dataset.split).toBe("vertical");
      expect(area(first)).toContain("--media-y: 0.5");
      expect(area(first)).toContain("--media-w: 1");
      fireEvent.click(screen.getByLabelText("expandShare"));
      expect(stage.querySelectorAll(".screen-share-resize")).toHaveLength(1);
      expect(area(second)).toContain("--media-h: 1");
      expect(container.querySelector("[data-camera-id]")).toBe(camera);
      expect(container.querySelector("[data-share-id=bob]")).toBe(first);
      expect(container.querySelector("[data-share-id=carol]")).toBe(second);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("should give two watched shares a box each", async () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });

    render(<ScreenShareView />);
    await frames();

    expect(Object.keys(lastLayout()?.shares ?? {}).sort()).toEqual(["bob", "carol"]);
    expect(screen.getByText("carol")).toBeInTheDocument();
  });

  it("should not offer the browser fullscreen, which the app's web view cannot enter", () => {
    render(<ScreenShareView />);

    expect(screen.queryByTitle("fullscreen")).not.toBeInTheDocument();
  });

  it("should draw only the cinema share, with square corners, while one is in cinema mode", async () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
    render(<ScreenShareView />);
    await frames();

    fireEvent.click(screen.getAllByRole("button").find((b) => b.className.includes("cinema"))!);
    await frames();

    expect(Object.keys(lastLayout()?.shares ?? {})).toHaveLength(1);
    expect(lastLayout()?.cornerRadius).toBe(0);
  });

  it("double taps into cinema and back without dropping either subscription or native box", async () => {
    useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
    const { container } = render(<ScreenShareView />);
    const boxes = container.querySelectorAll(".screen-share-native-box");
    fireEvent.doubleClick(boxes[1]);
    await frames();
    expect(Object.keys(lastLayout()?.shares ?? {})).toEqual(["carol"]);
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ bob: true, carol: true });
    fireEvent.doubleClick(boxes[1]);
    await frames();
    expect(Object.keys(lastLayout()?.shares ?? {}).sort()).toEqual(["bob", "carol"]);
    expect(container.querySelector(".screen-share-native-box")).toBe(boxes[0]);
    expect(boxes[1]).toBeInTheDocument();
  });

  it("should hide the native views when nothing is watched any more", async () => {
    render(<ScreenShareView />);
    await frames();
    h.hide.mockClear();

    act(() => useVoiceStore.setState({ watchingScreenShares: {} }));

    expect(h.hide).toHaveBeenCalled();
  });

  it("should read the stats overlay from the native room", async () => {
    useVoiceStore.setState({ streamStatsMode: "fps" });

    render(<ScreenShareView />);
    await act(async () => {});

    expect(h.stats).toHaveBeenCalledWith("bob");
  });
});
