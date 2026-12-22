/**
 * A phone's share reaches the page as a LiveKit participant the server names "<name> (Screen)" —
 * English, in every language. The panel shows the user's own name from the voice state instead.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@livekit/components-react", () => ({
  useTracks: () => [
    {
      participant: { identity: "bob_ss", name: "Bob (Screen)" },
      publication: { trackName: "screen", track: undefined },
      source: "screen_share",
    },
    {
      participant: { identity: "carol", name: "Carol" },
      publication: { trackName: "screen", track: undefined },
      source: "screen_share",
    },
  ],
  isTrackReference: () => true,
  VideoTrack: () => <video />,
}));
vi.mock("../../hooks/useMediaQuery", () => ({ useIsTouch: () => false }));
vi.mock("../../utils/nativePlugins", () => ({
  usesNativeVoice: () => false,
  nativeVoiceSetScreenShareLayout: async () => {},
  nativeVoiceHideScreenShares: async () => {},
  nativeVoiceScreenShareStats: async () => null,
}));

import { useAuthStore } from "../../stores/authStore";
import ScreenShareView from "./ScreenShareView";
import { useVoiceStore } from "../../stores/voiceStore";

beforeEach(() => {
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    voiceStates: { vc: [{ user_id: "bob", username: "bob", display_name: "Bob", is_streaming: true } as never] },
    nativeScreenShares: [],
    watchingScreenShares: { bob: true },
    streamStatsMode: "none", screenShareViewers: {}, _wsSend: null,
  });
});

describe("a phone share watched in the browser", () => {
  it("should be labelled with the user's name, not the server's suffixed participant name", () => {
    render(<ScreenShareView />);

    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText("Bob (Screen)")).not.toBeInTheDocument();
  });
});

it("offers the remote volume menu without local share quality controls", () => {
  render(<ScreenShareView />);
  fireEvent.click(screen.getByRole("button", { name: "screenShareOptions" }));
  expect(screen.getByText("screenShareVolume")).toBeVisible();
  expect(screen.queryByRole("button", { name: "1080p 30fps" })).toBeNull();
});

it("keeps one menu across buttons, right clicks, dismissals and unwatch", async () => {
  const user = userEvent.setup();
  useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true } });
  const { container } = render(<ScreenShareView />);
  const [bob, carol] = screen.getAllByRole("button", { name: "screenShareOptions" });
  await user.click(bob);
  await user.click(carol);
  expect(screen.getAllByText("screenShareVolume")).toHaveLength(1);
  expect(bob).toHaveAttribute("aria-expanded", "false");
  expect(carol).toHaveAttribute("aria-expanded", "true");
  await user.click(carol);
  expect(screen.queryByText("screenShareVolume")).toBeNull();
  await user.click(carol);
  fireEvent.contextMenu(container.querySelector("video")!);
  expect(bob).toHaveAttribute("aria-expanded", "true");
  expect(carol).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Escape}");
  expect(screen.queryByText("screenShareVolume")).toBeNull();
  await user.click(bob);
  await user.click(document.body);
  expect(screen.queryByText("screenShareVolume")).toBeNull();
  await user.click(bob);
  fireEvent.click(screen.getAllByRole("button", { name: "stopWatching" })[0]);
  expect(screen.queryByText("screenShareVolume")).toBeNull();
});

it("keeps viewer counts and stop actions on the right share, including phone identities", () => {
  const send = vi.fn();
  useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true },
    screenShareViewers: { bob: 3, carol: 7 }, _wsSend: send });
  const { container } = render(<ScreenShareView />);
  const [bob, carol] = container.querySelectorAll<HTMLElement>("[data-share-id]");
  expect(within(bob).getByText("3")).toBeVisible();
  expect(within(carol).getByText("7")).toBeVisible();
  fireEvent.click(within(bob).getByRole("button", { name: "stopWatching" }));
  expect(send).toHaveBeenCalledExactlyOnceWith("screen_share_watch", { streamer_user_id: "bob", watching: false });
  expect(useVoiceStore.getState().watchingScreenShares).toEqual({ carol: true });
  expect(bob).not.toBeInTheDocument();
  expect(carol).toBeInTheDocument();
});

it("enters and leaves fullscreen without changing watches or replacing videos", () => {
  const send = vi.fn();
  useVoiceStore.setState({ watchingScreenShares: { bob: true, carol: true }, _wsSend: send });
  const { container } = render(<ScreenShareView />);
  const [first, second] = container.querySelectorAll("video");
  const panel = first.closest<HTMLElement>("[data-share-id]")!;
  panel.requestFullscreen = vi.fn(async () => {});
  const exit = vi.fn(async () => {});
  try {
    fireEvent.doubleClick(within(panel).getByTitle("fullscreen"));
    expect(panel.requestFullscreen).not.toHaveBeenCalled();
    fireEvent.doubleClick(first);
    expect(panel.requestFullscreen).toHaveBeenCalledOnce();
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: panel });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
    fireEvent(document, new Event("fullscreenchange"));
    fireEvent.doubleClick(first);
    expect(exit).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({ bob: true, carol: true });
    expect(container.querySelector("video")).toBe(first);
    expect(second).toBeInTheDocument();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  }
});

it("offers quality on your own share and respects the browser restart lock", () => {
  const { user } = useAuthStore.getState();
  const { isStreaming } = useVoiceStore.getState();
  useAuthStore.setState({ user: { id: "bob" } as NonNullable<typeof user> });
  useVoiceStore.setState({ isStreaming: true });
  try {
    render(<ScreenShareView />);
    fireEvent.click(screen.getByRole("button", { name: "screenShareOptions" }));
    expect(screen.getByRole("button", { name: "1080p 30fps" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "stopWatching" }));
    expect(useVoiceStore.getState().isStreaming).toBe(true);
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({});
  } finally {
    useAuthStore.setState({ user });
    useVoiceStore.setState({ isStreaming });
  }
});
