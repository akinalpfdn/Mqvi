/**
 * A phone's share reaches the page as a LiveKit participant the server names "<name> (Screen)" —
 * English, in every language. The panel shows the user's own name from the voice state instead.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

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
    streamStatsMode: "none",
  });
});

describe("a phone share watched in the browser", () => {
  it("should be labelled with the user's name, not the server's suffixed participant name", () => {
    render(<ScreenShareView />);

    expect(screen.queryByRole("button", { name: "screenShareOptions" })).toBeNull();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText("Bob (Screen)")).not.toBeInTheDocument();
  });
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
  } finally {
    useAuthStore.setState({ user });
    useVoiceStore.setState({ isStreaming });
  }
});
