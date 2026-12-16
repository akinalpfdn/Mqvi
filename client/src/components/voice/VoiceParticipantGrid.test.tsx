/**
 * On iOS voice runs in the native room and the page's LiveKit room never connects, so listing that
 * room showed one nameless icon. There the grid lists the server's voice states instead.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const { nativeVoice, roomParticipants } = vi.hoisted(() => ({
  nativeVoice: { current: true },
  roomParticipants: { current: [] as { identity: string; name?: string }[] },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@livekit/components-react", () => ({
  useParticipants: () => roomParticipants.current,
  useIsSpeaking: () => false,
  useParticipantTracks: (_sources: unknown, id: string) => id === "peer"
    ? [{ source: "screen_share", publication: { isMuted: false } }] : [],
}));
vi.mock("../../utils/nativePlugins", () => ({ usesNativeVoice: () => nativeVoice.current }));
vi.mock("../../stores/voiceStore", async () => {
  const { create } = await import("zustand");
  return {
    useVoiceStore: create(() => ({
      currentVoiceChannelId: null as string | null,
      voiceStates: {},
      activeSpeakers: {},
      watchingScreenShares: {},
    })),
  };
});
vi.mock("../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ user: { id: "me" } })) };
});
vi.mock("../../stores/soundboardStore", async () => {
  const { create } = await import("zustand");
  return { useSoundboardStore: create(() => ({ playingSound: null })) };
});
vi.mock("./VoiceUserContextMenu", () => ({ default: () => null }));

import { DirectCallContext } from "./directCall";
import VoiceParticipantGrid from "./VoiceParticipantGrid";
import { useVoiceStore } from "../../stores/voiceStore";
import type { VoiceState } from "../../types";

function state(userId: string, displayName: string): VoiceState {
  return {
    user_id: userId,
    channel_id: "ch",
    username: userId,
    display_name: displayName,
    avatar_url: "",
    is_muted: false,
    is_deafened: false,
    is_streaming: false,
    is_server_muted: false,
    is_server_deafened: false,
  };
}

function tileOf(name: string): HTMLElement {
  return screen.getByText(name).closest(".voice-participant") as HTMLElement;
}

beforeEach(() => {
  nativeVoice.current = true;
  // What the unconnected JS room reports on iOS: the lone local participant, with no name.
  roomParticipants.current = [{ identity: "" }];
  useVoiceStore.setState({
    currentVoiceChannelId: "ch",
    voiceStates: { ch: [state("alice", "Alice"), state("bob", "Bob")] },
    activeSpeakers: {},
    watchingScreenShares: {},
  });
});

describe("the voice room grid", () => {
  // Phones show two columns, centred up to eight people; past that the grid starts at the top and scrolls.
  it("should start at the top past eight people, and stay centred up to eight", () => {
    const people = (n: number) => Array.from({ length: n }, (_, i) => state(`u${i}`, `User ${i}`));
    useVoiceStore.setState({ voiceStates: { ch: people(8) } });
    const { container, unmount } = render(<VoiceParticipantGrid />);
    expect(container.querySelector(".voice-room-grid")?.classList.contains("crowded")).toBe(false);
    unmount();

    useVoiceStore.setState({ voiceStates: { ch: people(9) } });
    const nine = render(<VoiceParticipantGrid />);
    expect(nine.container.querySelector(".voice-room-grid")?.classList.contains("crowded")).toBe(true);
  });

  it("shows everyone in the channel by name on iOS", () => {
    const { container } = render(<VoiceParticipantGrid />);

    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(container.querySelectorAll(".voice-participant")).toHaveLength(2);
  });

  it("rings whoever the native room reports as speaking on iOS", () => {
    useVoiceStore.setState({ activeSpeakers: { bob: true } });
    render(<VoiceParticipantGrid />);

    const speaking = (name: string) =>
      within(tileOf(name)).getByText(name.charAt(0)).classList.contains("speaking");
    expect(speaking("Bob")).toBe(true);
    expect(speaking("Alice")).toBe(false);
  });

  it("still lists the page's LiveKit room elsewhere", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice", name: "alice" }];
    const { container } = render(<VoiceParticipantGrid />);

    expect(screen.getByText("Alice")).toBeTruthy();
    expect(container.querySelectorAll(".voice-participant")).toHaveLength(1);
  });
});

// A moderator's server mute or deafen shows on the tile, in the server's colour, as it does in the
// sidebar; the user's own mute keeps its own.
describe("the tile's mute mark", () => {
  it.each([
    { name: "a server mute", flags: { is_server_muted: true }, byServer: true },
    { name: "a server deafen", flags: { is_server_deafened: true }, byServer: true },
    { name: "the user's own mute", flags: { is_muted: true }, byServer: false },
    { name: "a server mute over the user's own", flags: { is_muted: true, is_server_muted: true }, byServer: true },
  ])("should mark $name", ({ flags, byServer }) => {
    useVoiceStore.setState({ voiceStates: { ch: [{ ...state("alice", "Alice"), ...flags }] } });

    render(<VoiceParticipantGrid />);

    const mark = tileOf("Alice").querySelector(".voice-participant-overlay");
    expect(mark).not.toBeNull();
    expect(mark?.classList.contains("by-server")).toBe(byServer);
  });
});


it("shows the DM identity and offers an unsubscribed screen without channel presence", () => {
  nativeVoice.current = false;
  roomParticipants.current = [{ identity: "me" }, { identity: "peer" }];
  const toggle = vi.fn();
  useVoiceStore.setState({
    currentVoiceChannelId: null, voiceStates: {}, screenShareViewers: {}, toggleWatchScreenShare: toggle,
  });
  render(
    <DirectCallContext.Provider value={{
      id: "dm", status: "active", call_type: "voice", created_at: "",
      caller_id: "me", caller_username: "me", caller_display_name: null, caller_avatar: null,
      receiver_id: "peer", receiver_username: "other", receiver_display_name: "Peer", receiver_avatar: null,
    }}>
      <VoiceParticipantGrid />
    </DirectCallContext.Provider>
  );
  expect(toggle).not.toHaveBeenCalled();
  fireEvent.click(within(tileOf("Peer")).getByRole("button", { name: "watchScreenShare" }));
  expect(toggle).toHaveBeenCalledWith("peer");
});
