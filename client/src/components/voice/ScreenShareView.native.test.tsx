/**
 * In native voice the page's LiveKit room never connects, so watching a share showed nothing: the
 * panels came from its (empty) tracks. They come from the native room's published shares now, and
 * the native room draws each one into the box its panel lays out.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  setLayout: vi.fn<(layout: { shares: Record<string, unknown>; cornerRadius: number }) => Promise<void>>().mockResolvedValue(undefined),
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
