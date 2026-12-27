/**
 * On iOS voice runs in the native room and the page's LiveKit room never connects, so listing that
 * room showed one nameless icon. There the grid lists the server's voice states instead.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ResizeObserverStub } from "../../test/resizeObserverStub";

const { nativeVoice, roomParticipants, cameras, shares } = vi.hoisted(() => ({
  nativeVoice: { current: true },
  cameras: { current: [] as { participant: { identity: string }; publication: { isMuted: boolean } }[] },
  /** Who publishes a screen share: LiveKit identities, as the room has them. */
  shares: { current: ["peer"] },
  roomParticipants: { current: [] as { identity: string; name?: string; isLocal?: boolean }[] },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@livekit/components-react", () => ({
  useParticipants: () => roomParticipants.current,
  useIsSpeaking: () => false,
  useTracks: ([first]: (string | { source: string })[]) =>
    (typeof first === "string" ? first : first.source) === "camera" ? cameras.current : shares.current.map(shareOf),
  VideoTrack: ({ className, manageSubscription }: { className: string; manageSubscription: boolean }) =>
    <video className={className} data-managed={manageSubscription} />,
  // One identity's own tracks, as the real hook gives them: never those of its "_ss" connection.
  useParticipantTracks: (sources: string[], id: string) =>
    sources.includes("screen_share") ? shares.current.filter((identity) => identity === id).map(shareOf) : [],
}));
function shareOf(identity: string) {
  return { source: "screen_share", participant: { identity }, publication: { isMuted: false } };
}
vi.mock("../../utils/nativePlugins", () => ({ usesNativeVoice: () => nativeVoice.current }));
vi.mock("../../stores/p2pCallStore", async () => {
  const { create } = await import("zustand");
  return { useP2PCallStore: create(() => ({ activeCall: null, systemMuted: false })) };
});
vi.mock("../../stores/voiceStore", async () => {
  const { create } = await import("zustand");
  return {
    useVoiceStore: create(() => ({
      currentVoiceChannelId: null as string | null,
      voiceStates: {},
      nativeScreenShares: [],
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

vi.mock("../../errorReporting", () => ({ reportMedia: vi.fn() }));
import { reportMedia } from "../../errorReporting";
import { DirectCallContext } from "./directCall";
import VoiceParticipantGrid from "./VoiceParticipantGrid";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import type { P2PCall, VoiceState } from "../../types";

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
  cameras.current = [];
  shares.current = ["peer"];
  useRoomCameraStore.setState({ hidden: new Set(), native: null });
  // What the unconnected JS room reports on iOS: the lone local participant, with no name.
  roomParticipants.current = [{ identity: "" }];
  useVoiceStore.setState({
    currentVoiceChannelId: "ch",
    voiceStates: { ch: [state("alice", "Alice"), state("bob", "Bob")] },
    activeSpeakers: {},
    watchingScreenShares: {},
    screenShareViewers: {},
    nativeScreenShares: [],
  });
});

const privateCall: P2PCall = {
  id: "dm", status: "active", call_type: "video", created_at: "",
  caller_id: "peer", caller_username: "peer", caller_display_name: "Peer", caller_avatar: null,
  receiver_id: "me", receiver_username: "me", receiver_display_name: "Me", receiver_avatar: null,
};

// A phone and the desktop helper share from a connection of their own, "{id}_ss". The call showed only
// what the person's own connection published, so nobody could open a phone's share from the web.
it.each(["peer", "peer_ss"])("offers to watch a share in a call, whichever connection sends it (%s)", (identity) => {
  nativeVoice.current = false;
  shares.current = [identity];
  roomParticipants.current = [{ identity: "peer" }, { identity: "me", isLocal: true }, { identity: "peer_ss" }];
  render(<DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one" }}>
    <VoiceParticipantGrid />
  </DirectCallContext.Provider>);

  const watch = screen.getAllByRole("button", { name: "watchScreenShare" });
  expect(watch).toHaveLength(1);
  expect(screen.getByRole("group", { name: "Peer" })).toContainElement(watch[0]);
});

it("reports a persistent remote mute mismatch, ignoring local and brief overlaps", () => {
  vi.useFakeTimers();
  try {
    const room = { generation: 1, localId: "me", front: true, allowed: true, cameras: [], reconnecting: false };
    useVoiceStore.setState({ activeSpeakers: { me: true, peer: true } });
    useRoomCameraStore.setState({ native: { ...room, muted: ["me", "peer"] } });
    render(<DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one" }}>
      <VoiceParticipantGrid />
    </DirectCallContext.Provider>);
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => useRoomCameraStore.setState({ native: { ...room, muted: ["me"] } }));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(reportMedia).not.toHaveBeenCalled();
    act(() => useRoomCameraStore.setState({ native: { ...room, muted: ["me", "peer"] } }));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(reportMedia).toHaveBeenCalledExactlyOnceWith("mic.remote.speaking_while_muted", { scope: "dm" });
  } finally {
    vi.useRealTimers();
  }
});

it("shows only the peer's reported DM mute, independent of channel moderation and local audio", () => {
  useVoiceStore.setState({
    voiceStates: { ch: [{ ...state("peer", "Peer"), is_server_muted: true, is_server_deafened: true }] },
    isMuted: false, isDeafened: false,
  });
  const room = { generation: 2, localId: "me", front: true, allowed: true, cameras: [], reconnecting: false };
  useRoomCameraStore.setState({ native: { ...room, muted: [] } });
  render(<DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one" }}>
    <VoiceParticipantGrid />
  </DirectCallContext.Provider>);
  const badge = (name: string) => screen.getByRole("group", { name }).querySelector(".voice-participant-overlay");
  expect(badge("Peer")).toBeNull();
  act(() => useRoomCameraStore.setState({ native: { ...room, muted: ["peer"] } }));
  expect(badge("Peer")).not.toBeNull();
  expect(badge("Me")).toBeNull();
  act(() => useRoomCameraStore.setState({ native: { ...room, muted: [] } }));
  expect(badge("Peer")).toBeNull();
});

it.each([false, true])("keeps the peer large in a private call and swaps only on tap (native=%s)", (native) => {
  nativeVoice.current = native;
  roomParticipants.current = [{ identity: "peer" }, { identity: "me", isLocal: true }];
  cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
  useRoomCameraStore.setState({ native: {
    generation: 1, localId: "me", front: true, allowed: true, cameras: ["me", "peer"],
    muted: [], reconnecting: false, ratios: { me: 9 / 16, peer: 16 / 9 },
  } });
  const { container } = render(
    <DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one" }}>
      <VoiceParticipantGrid />
    </DirectCallContext.Provider>
  );
  const grid = container.querySelector(".voice-room-grid")!;
  const self = screen.getByRole("group", { name: "Me" });
  const peer = screen.getByRole("group", { name: "Peer" });
  expect(grid.querySelector(".voice-participant-name")).toBeNull();
  expect(screen.queryByTitle("toggleLayout")).toBeNull();
  expect(self).toHaveAttribute("data-preview");
  expect(peer).not.toHaveAttribute("data-preview");
  expect(self.querySelector(".camera-options")).toBeNull();
  const selfFeed = self.querySelector(".call-camera");
  const peerFeed = peer.querySelector(".call-camera");
  const preview = within(self).getByRole("button", { name: "swapCameras" });
  preview.setPointerCapture = vi.fn();
  fireEvent.pointerDown(preview, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(preview, { pointerId: 1, clientX: 130, clientY: 140 });
  fireEvent.lostPointerCapture(preview, { pointerId: 1 });
  fireEvent.click(preview, { detail: 1 });
  expect(self).toHaveAttribute("data-preview");
  expect(grid).toHaveStyle("--pip-x: 30px");
  fireEvent.pointerDown(preview, { pointerId: 2, button: 0 });
  fireEvent.click(preview, { detail: 1 });
  expect(peer).toHaveAttribute("data-preview");
  expect(self).not.toHaveAttribute("data-preview");
  expect(self.querySelector(".call-camera")).toBe(selfFeed);
  expect(peer.querySelector(".call-camera")).toBe(peerFeed);
  act(() => useVoiceStore.setState({ watchingScreenShares: { peer: true } }));
  expect(container.querySelector(".voice-grid-strip [data-preview]")).toBeNull();
  act(() => useVoiceStore.setState({ watchingScreenShares: {} }));
  expect(peer).toHaveAttribute("data-preview");
  act(() => useRoomCameraStore.getState().toggleHidden("peer"));
  expect(screen.queryByTitle("swapCameras")).toBeNull();
  act(() => useRoomCameraStore.getState().toggleHidden("peer"));
  expect(self).toHaveAttribute("data-preview");
});

it("requires explicit 1:1 layout and matching identities even when only two cameras are visible", () => {
  nativeVoice.current = false;
  roomParticipants.current = [{ identity: "me", isLocal: true }, { identity: "peer" }];
  cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
  const { container, rerender } = render(
    <DirectCallContext.Provider value={privateCall}><VoiceParticipantGrid /></DirectCallContext.Provider>
  );
  expect(screen.getByTitle("toggleLayout")).toBeTruthy();
  rerender(
    <DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one", caller_id: "other" }}>
      <VoiceParticipantGrid />
    </DirectCallContext.Provider>
  );
  expect(container.querySelector("[data-private]")).toBeNull();
  expect(screen.getByTitle("toggleLayout")).toBeTruthy();
});

describe("the voice room grid", () => {
  it("preserves the viewer's split through a republish, but forgets it on unwatch", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }, { identity: "bob" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });
    const room = (shareIds: string[]) => <VoiceParticipantGrid shareIds={shareIds} />;
    const { container, rerender } = render(room(["bob"]));
    fireEvent.click(screen.getByLabelText("splitWithCamera"));
    fireEvent.click(screen.getByLabelText("toggleLayout"));
    const stage = container.querySelector<HTMLElement>(".share-camera-stage")!;
    rerender(room([]));
    rerender(room(["bob"]));
    expect(stage.dataset.split).toBe("vertical");
    rerender(room([]));
    act(() => useVoiceStore.setState({ watchingScreenShares: {} }));
    act(() => useVoiceStore.setState({ watchingScreenShares: { bob: true } }));
    rerender(room(["bob"]));
    expect(stage.dataset.split).toBeUndefined();
  });

  it("drags the local thumbnail onto a share and keeps the reversed order while resizing", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice", isLocal: true }, { identity: "bob" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });
    const { container, rerender } = render(
      <VoiceParticipantGrid shareIds={["bob"]}>
        <div className="screen-share-view"><div data-share-id="bob" data-testid="screen" /></div>
      </VoiceParticipantGrid>
    );
    const share = screen.getByTestId("screen");
    const camera = container.querySelector<HTMLElement>(".call-camera")!;
    const stage = container.querySelector<HTMLElement>(".share-camera-stage")!;
    expect(container.querySelector(".camera-options")).toBeNull();
    const hit = vi.fn<() => Element | null>(() => share);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hit });
    vi.spyOn(share, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    const drag = () => {
      fireEvent.pointerDown(camera, { isPrimary: true, pointerId: 3, button: 0, clientX: 200, clientY: 520 });
      fireEvent.pointerMove(window, { pointerId: 3, clientX: 40, clientY: 200 });
    };
    const release = () => fireEvent.pointerUp(window, { pointerId: 3, clientX: 40, clientY: 200 });
    try {
      drag();
      expect(share.dataset.mediaDrop).toBe("left");
      expect(document.querySelector(".media-drag-label")).toHaveTextContent("Alice");
      fireEvent.keyDown(window, { key: "Escape" });
      release();
      expect(share.dataset.mediaDrop).toBeUndefined();
      expect(document.querySelector(".media-drag-label")).toBeNull();
      expect(stage.dataset.split).toBeUndefined();
      drag();
      hit.mockReturnValueOnce(null);
      release();
      expect(stage.dataset.split).toBeUndefined();
      drag();
      release();
      expect(stage.dataset.split).toBe("horizontal");
      expect(tileOf("Alice").style.getPropertyValue("--media-x")).toBe("0");
      expect(container.querySelector(".camera-options")).toBeTruthy();
      expect(container.querySelector(".call-camera")).toBe(camera);
      expect(fireEvent.click(camera, { detail: 1 })).toBe(false);
      const divider = stage.querySelector<HTMLElement>(".screen-share-resize")!;
      divider.setPointerCapture = vi.fn();
      Object.defineProperty(stage.querySelector(".media-dividers")!, "clientWidth", { value: 600 });
      const position = tileOf("Alice").style;
      fireEvent.pointerDown(divider, { pointerId: 4, button: 0, clientX: 300 });
      fireEvent.pointerMove(divider, { pointerId: 4, clientX: 360 });
      fireEvent.pointerUp(divider, { pointerId: 4 });
      expect(tileOf("Alice").style.getPropertyValue("--media-x")).toBe("0");
      expect(position.getPropertyValue("--media-w")).toBe("0.6");
      drag();
      rerender(<VoiceParticipantGrid />);
      release();
      expect(share.dataset.mediaDrop).toBeUndefined();
      expect(document.querySelector(".media-drag-label")).toBeNull();
      expect(stage.dataset.split).toBeUndefined();
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("moves a camera to the top edge, then swaps the two feeds on a center drop", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }, { identity: "bob" }];
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    const { container } = render(<VoiceParticipantGrid />);
    const [first, second] = container.querySelectorAll(".call-camera");
    const grid = container.querySelector<HTMLElement>(".voice-room-grid")!;
    const target = first.closest<HTMLElement>("[data-camera-id]")!;
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => first });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    try {
      for (const y of [10, 200]) {
        fireEvent.pointerDown(second, { isPrimary: true, pointerId: 2, button: 0, clientX: 700, clientY: 200 });
        fireEvent.pointerMove(window, { pointerId: 2, clientX: 200, clientY: y });
        fireEvent.pointerUp(window, { pointerId: 2, clientX: 200, clientY: y });
        expect(grid.dataset.split).toBe("vertical");
        expect(grid.dataset.reversed).toBe(y === 10 ? "true" : undefined);
        expect(grid.querySelector(".call-camera")).toBe(first);
      }
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("swaps only the dropped cameras in a larger grid and leaves the other feeds mounted", () => {
    nativeVoice.current = false;
    roomParticipants.current = ["alice", "bob", "carol"].map((identity) => ({ identity }));
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    const { container } = render(<VoiceParticipantGrid />);
    const [a, b, c] = container.querySelectorAll(".call-camera");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => c });
    try {
      fireEvent.pointerDown(a, { isPrimary: true, pointerId: 7, button: 0, clientX: 80, clientY: 200 });
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 600, clientY: 200 });
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 600, clientY: 200 });
      const reordered = container.querySelectorAll(".call-camera");
      expect(reordered[0]).toBe(c);
      expect(reordered[1]).toBe(b);
      expect(reordered[2]).toBe(a);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("tiles three shares with a camera and keeps the audio strip outside the camera pane", () => {
    nativeVoice.current = false;
    roomParticipants.current = ["alice", "bob", "carol", "dan"].map((identity) => ({ identity }));
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    useVoiceStore.setState({ watchingScreenShares: { alice: true, bob: true, carol: true } });
    const { container } = render(<VoiceParticipantGrid shareIds={["alice", "bob", "carol"]} />);
    const camera = container.querySelector(".call-camera");
    expect(tileOf("Alice").style.getPropertyValue("--media-w")).toBe("0.5");
    expect(tileOf("Alice").style.getPropertyValue("--media-h")).toBe("0.5");
    expect(container.querySelectorAll(".screen-share-resize")).toHaveLength(3);
    expect(container.querySelectorAll(".share-camera-stage > .voice-grid-strip .voice-participant-compact")).toHaveLength(3);
    fireEvent.click(screen.getByLabelText("expandShare"));
    expect(container.querySelectorAll(".screen-share-resize")).toHaveLength(2);
    expect(container.querySelector(".voice-grid-strip .call-camera")).toBe(camera);
    fireEvent.click(screen.getByLabelText("splitWithCamera"));
    expect(container.querySelector(".voice-camera-focus .call-camera")).toBe(camera);
  });

  it("lets either camera return to the strip and rejoin the shared grid without remounting", () => {
    nativeVoice.current = false;
    roomParticipants.current = ["alice", "bob"].map((identity) => ({ identity }));
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    useVoiceStore.setState({ watchingScreenShares: { alice: true, bob: true } });
    const { container } = render(<VoiceParticipantGrid shareIds={["alice", "bob"]} />);
    const camerasBefore = [...container.querySelectorAll(".call-camera")];
    expect(container.querySelectorAll(".voice-camera-focus .call-camera")).toHaveLength(2);
    expect(container.querySelector(".voice-grid-strip")).toBeNull();
    fireEvent.click(screen.getAllByLabelText("exitCameraFocus")[1]);
    expect(container.querySelectorAll(".voice-grid-strip .call-camera")).toHaveLength(2);
    fireEvent.click(screen.getAllByLabelText("focusCamera")[1]);
    const after = container.querySelectorAll(".voice-camera-focus .call-camera");
    expect(after[0]).toBe(camerasBefore[0]);
    expect(after[1]).toBe(camerasBefore[1]);
  });

  it("keeps the same watch toggle available in the strip and on the expanded camera", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    const { toggleWatchScreenShare } = useVoiceStore.getState();
    const toggle = vi.fn((id: string) => useVoiceStore.setState((s) => ({
      watchingScreenShares: { ...s.watchingScreenShares, [id]: !s.watchingScreenShares[id] },
    })));
    useVoiceStore.setState({
      voiceStates: { ch: [{ ...state("alice", "Alice"), is_streaming: true }] },
      watchingScreenShares: { bob: true }, screenShareViewers: { alice: 3 }, toggleWatchScreenShare: toggle,
    });
    try {
      const { rerender } = render(<VoiceParticipantGrid shareIds={["bob"]} />);
      const start = screen.getByRole("button", { name: "watchScreenShare" });
      fireEvent.click(start);
      expect(screen.getByRole("button", { name: "stopWatching" })).toBe(start);
      rerender(<VoiceParticipantGrid shareIds={["alice_ss"]} />);
      expect(screen.getByRole("button", { name: "stopWatching" })).toBe(start);
      fireEvent.click(start);
      expect(useVoiceStore.getState().watchingScreenShares).toEqual({ alice: false, bob: true });
      fireEvent.click(screen.getByRole("button", { name: "watchScreenShare" }));
      fireEvent.click(screen.getByLabelText("splitWithCamera"));
      const caption = screen.getByText("Alice").closest<HTMLElement>(".voice-participant-caption")!;
      expect(within(caption).queryByText("3")).toBeNull();
      fireEvent.click(within(caption).getByRole("button", { name: "stopWatching" }));
      expect(useVoiceStore.getState().watchingScreenShares).toEqual({ alice: false, bob: true });
      expect(within(caption).getByRole("button", { name: "watchScreenShare" })).toBeVisible();
    } finally {
      act(() => useVoiceStore.setState({ toggleWatchScreenShare }));
    }
  });

  it.each([false, true])("splits one share with a camera without replacing either feed (native=%s)", (native) => {
    nativeVoice.current = native;
    roomParticipants.current = [{ identity: "alice" }, { identity: "bob" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    useRoomCameraStore.setState({ native: native ? {
      generation: 1, localId: "bob", front: true, allowed: true, cameras: ["alice"],
      muted: [], reconnecting: false,
    } : null });
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });
    const room = (id?: string) => (
      <VoiceParticipantGrid shareIds={id ? [id] : []}>
        <div className="screen-share-view"><video data-testid="share" /></div>
      </VoiceParticipantGrid>
    );
    const { container, rerender } = render(room("bob"));
    const stage = container.querySelector<HTMLElement>(".share-camera-stage")!;
    const camera = stage.querySelector<HTMLElement>(".call-camera")!;
    const video = screen.getByTestId("share");
    expect(camera.closest(".voice-grid-strip")).toBeTruthy();
    expect(stage.dataset.split).toBeUndefined();
    fireEvent.click(screen.getByLabelText("splitWithCamera"));
    expect(stage.dataset.split).toBe("horizontal");
    expect(tileOf("Alice")).toContainElement(camera);
    expect(screen.getByText("Bob")).toBeInTheDocument();

    const divider = stage.querySelector<HTMLElement>(".screen-share-resize")!;
    divider.setPointerCapture = vi.fn();
    Object.defineProperty(stage.querySelector(".media-dividers")!, "clientWidth", { value: 600 });
    const position = tileOf("Alice").style;
    fireEvent.pointerDown(divider, { pointerId: 2, button: 0, clientX: 300 });
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 360 });
    expect(position.getPropertyValue("--media-x")).toBe("0.6");
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 650 });
    expect(position.getPropertyValue("--media-x")).toBe("0.8");
    fireEvent.pointerUp(divider, { pointerId: 2 });
    fireEvent.doubleClick(divider);
    expect(position.getPropertyValue("--media-x")).toBe("0.5");
    fireEvent.click(screen.getByLabelText("toggleLayout"));
    expect(stage.dataset.split).toBe("vertical");
    fireEvent.click(screen.getByLabelText("expandShare"));
    expect(camera.closest(".voice-grid-strip")).toBeTruthy();
    expect(stage.querySelector(".screen-share-resize")).toBeNull();

    fireEvent.click(screen.getByLabelText("focusCamera"));
    expect(stage.dataset.split).toBe("horizontal");
    rerender(room("carol"));
    expect(stage.dataset.split).toBeUndefined();
    expect(screen.getByTestId("share")).toBe(video);
    expect(camera.closest(".voice-grid-strip")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("splitWithCamera"));
    rerender(room());
    expect(screen.queryByLabelText("splitWithCamera")).toBeNull();
    expect(stage.querySelector(".screen-share-resize")).toBeNull();
    expect(stage.querySelector(".call-camera")).toBe(camera);
  });

  it.each([false, true])("adjusts two cameras locally without replacing their feeds (native=%s)", (native) => {
    nativeVoice.current = native;
    roomParticipants.current = [{ identity: "alice" }, { identity: "bob" }];
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    useRoomCameraStore.setState({ native: native ? {
      generation: 1, localId: "alice", front: true, allowed: true, cameras: ["alice", "bob"],
      muted: [], reconnecting: false, ratios: { alice: 16 / 9, bob: 9 / 16 },
    } : null });
    const { container } = render(<VoiceParticipantGrid />);
    const grid = container.querySelector<HTMLElement>(".voice-room-grid")!;
    const original = grid.querySelector(".call-camera");
    Object.defineProperties(grid, { clientWidth: { value: 360 }, clientHeight: { value: 540 } });
    act(() => ResizeObserverStub.flush());
    expect(grid.dataset.split).toBe("vertical");
    fireEvent.click(screen.getByRole("button", { name: "toggleLayout" }));
    fireEvent.click(screen.getByRole("button", { name: "swapCameras" }));
    expect(grid.dataset.split).toBe("horizontal");
    expect(grid.dataset.reversed).toBe("true");
    const divider = grid.querySelector<HTMLElement>(".screen-share-resize")!;
    divider.setPointerCapture = vi.fn();
    Object.defineProperty(tileOf("Alice"), "offsetWidth", { value: 300 });
    Object.defineProperty(tileOf("Bob"), "offsetWidth", { value: 100 });
    fireEvent.pointerDown(divider, { pointerId: 1, button: 0, clientX: 100 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 120 });
    expect(grid.style.getPropertyValue("--camera-first")).toBe("0.3");
    fireEvent.pointerCancel(divider, { pointerId: 1 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 400 });
    expect(grid.style.getPropertyValue("--camera-first")).toBe("0.3");
    fireEvent.click(screen.getAllByLabelText("focusCamera")[0]);
    expect(screen.queryByTitle("toggleLayout")).toBeNull();
    fireEvent.click(screen.getByLabelText("exitCameraFocus"));
    expect(grid.querySelector(".call-camera")).toBe(original);
    expect(grid.dataset.reversed).toBe("true");
    fireEvent.doubleClick(grid.querySelector(".screen-share-resize")!);
    expect(grid.dataset.split).toBe("vertical");
    expect(grid.dataset.reversed).toBeUndefined();
    act(() => useVoiceStore.setState({ watchingScreenShares: { bob: true } }));
    expect(screen.queryByTitle("toggleLayout")).toBeNull();
    act(() => useVoiceStore.setState({ watchingScreenShares: {} }));
    act(() => useRoomCameraStore.getState().toggleHidden("bob"));
    expect(grid.querySelectorAll(".call-camera")).toHaveLength(1);
    expect(screen.queryByTitle("toggleLayout")).toBeNull();
    act(() => useRoomCameraStore.setState({ native: null, hidden: new Set() }));
  });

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

  it("focuses and switches cameras without remounting the videos, then returns to the share strip", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }, { identity: "bob" }];
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    useVoiceStore.setState({ watchingScreenShares: { bob: true } });
    const { container } = render(<VoiceParticipantGrid />);
    const [alice, bob] = container.querySelectorAll("video");
    fireEvent.click(alice);
    expect(tileOf("Alice")).toContainElement(alice);
    expect(bob.closest(".voice-participant-compact")).toBeTruthy();
    fireEvent.click(bob);
    expect(tileOf("Bob")).toContainElement(bob);
    fireEvent.keyDown(bob, { key: "Escape" });
    expect(container.querySelector(".voice-grid-strip")).toContainElement(alice);
    expect(container.querySelector(".voice-grid-strip")).toContainElement(bob);
  });

  it("releases the managed video when hidden and clears focus on hide or mute", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    const { container, rerender } = render(<VoiceParticipantGrid />);
    const toggle = () => act(() => useRoomCameraStore.getState().toggleHidden("alice"));
    fireEvent.click(screen.getByLabelText("focusCamera"));
    expect(screen.getByLabelText("exitCameraFocus")).toBeTruthy();
    toggle();
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(".voice-room-grid")).toContainElement(tileOf("Alice"));
    toggle();
    expect(container.querySelector("video[data-managed=true]")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("focusCamera"));
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: true } }];
    rerender(<VoiceParticipantGrid />);
    expect(container.querySelector(".voice-camera-focus")).toBeNull();
  });

  it("keeps double click reserved for fullscreen", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice" }];
    cameras.current = [{ participant: roomParticipants.current[0], publication: { isMuted: false } }];
    const { container } = render(<VoiceParticipantGrid />);
    const video = container.querySelector("video")!;
    video.requestFullscreen = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      fireEvent.click(video, { detail: 1 });
      fireEvent.doubleClick(video);
      act(() => vi.advanceTimersByTime(300));
      expect(video.requestFullscreen).toHaveBeenCalledOnce();
      expect(container.querySelector(".voice-camera-focus")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders visible cameras alongside shares, mirrors only self and keeps the server mute indicator", () => {
    nativeVoice.current = false;
    roomParticipants.current = [{ identity: "alice", isLocal: true }, { identity: "bob" }];
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    useVoiceStore.setState({
      voiceStates: { ch: [state("alice", "Alice"), { ...state("bob", "Bob"), is_server_muted: true }] },
      watchingScreenShares: { bob: true },
    });
    const { container, rerender } = render(<VoiceParticipantGrid />);
    expect(container.querySelectorAll(".voice-grid-strip video[data-managed=true]")).toHaveLength(2);
    expect(container.querySelectorAll("video.local")).toHaveLength(1);
    expect(container.querySelector(".voice-camera-frame .by-server")).not.toBeNull();
    cameras.current = [{ participant: { identity: "alice" }, publication: { isMuted: true } }];
    rerender(<VoiceParticipantGrid />);
    expect(container.querySelector("video")).toBeNull();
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


it("sizes a native camera using rotation-corrected frames and follows orientation changes", () => {
  nativeVoice.current = true;
  const camera = {
    generation: 1, localId: "alice", front: true, allowed: true, cameras: ["alice"],
    muted: [], reconnecting: false, ratios: { alice: 9 / 16 },
  };
  useVoiceStore.setState({ currentVoiceChannelId: "ch", voiceStates: { ch: [state("alice", "Alice")] } });
  useRoomCameraStore.setState({ native: camera });
  try {
    const { container } = render(<VoiceParticipantGrid />);
    const button = container.querySelector<HTMLButtonElement>(".voice-camera-button");
    expect(button?.style.getPropertyValue("--camera-ratio")).toBe(String(9 / 16));
    act(() => useRoomCameraStore.setState({ native: { ...camera, ratios: { alice: 16 / 9 } } }));
    expect(button?.style.getPropertyValue("--camera-ratio")).toBe(String(16 / 9));
  } finally {
    act(() => useRoomCameraStore.setState({ native: null }));
  }
});

it.each([true, false])("shows the DM identity and offers an unsubscribed screen without channel presence (native=%s)", (native) => {
  nativeVoice.current = native;
  useVoiceStore.setState({ nativeScreenShares: [{ userId: "peer", identity: "peer", trackName: "stream" }] });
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

it("keeps both group names after the original caller leaves, even with two cameras", () => {
  const group = { id: "team", membership_id: "member", name: "Team",
    participants: [state("me", "Me"), state("third", "Third")] };
  useRoomCameraStore.setState({ native: { generation: 2, localId: "me", front: true, allowed: true,
    cameras: ["me", "third"], muted: [], reconnecting: false } });
  render(<DirectCallContext.Provider value={{ ...privateCall, group }}>
    <VoiceParticipantGrid />
  </DirectCallContext.Provider>);
  expect(tileOf("Third")).toBeTruthy();
  expect(tileOf("Me")).toBeTruthy();
  expect(screen.queryByText("Peer")).toBeNull();
});

describe("the camera flip on the user's own video", () => {
  const select = vi.fn();
  const controls = { on: true, busy: false, deviceId: "front", devices: [], toggle: vi.fn(), select };
  const native = {
    generation: 1, localId: "me", front: true, allowed: true, cameras: ["me", "peer"], muted: [], reconnecting: false,
  };
  const flip = () => screen.queryByRole("button", { name: "switchCamera" });

  beforeEach(() => {
    select.mockReset();
    useRoomCameraStore.setState({ native, controls });
  });
  afterEach(() => {
    act(() => useRoomCameraStore.setState({ native: null, controls: null }));
  });

  function renderCall() {
    return render(<DirectCallContext.Provider value={{ ...privateCall, layout: "one-to-one" }}>
      <VoiceParticipantGrid />
    </DirectCallContext.Provider>);
  }

  it("should stand beside the user's own video only, small or large", () => {
    renderCall();
    expect(screen.getAllByRole("button", { name: "switchCamera" })).toHaveLength(1);
    const self = screen.getByRole("group", { name: "Me" });
    expect(self).toContainElement(flip());
    expect(flip()?.closest(".voice-camera-button")).toBeNull();

    fireEvent.click(within(self).getByRole("button", { name: "swapCameras" }));
    expect(screen.getByRole("group", { name: "Peer" })).toHaveAttribute("data-preview");
    expect(screen.getByRole("group", { name: "Me" })).toContainElement(flip());
  });

  it("should turn to the other camera, without swapping or moving the video", () => {
    const { container } = renderCall();
    const button = flip()!;
    fireEvent.pointerDown(button, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(button, { clientX: 60, clientY: 60 });
    fireEvent.pointerUp(button);
    fireEvent.click(button);

    expect(select).toHaveBeenCalledExactlyOnceWith("back");
    expect(screen.getByRole("group", { name: "Me" })).toHaveAttribute("data-preview");
    expect(container.querySelector<HTMLElement>("[data-private]")?.style.getPropertyValue("--pip-x")).toBe("");

    act(() => useRoomCameraStore.setState({ controls: { ...controls, deviceId: "back" } }));
    fireEvent.click(button);
    expect(select).toHaveBeenLastCalledWith("front");
  });

  it("should wait while the camera is turning, and go with it", () => {
    renderCall();
    act(() => useRoomCameraStore.setState({ controls: { ...controls, busy: true } }));
    expect(flip()).toBeDisabled();
    act(() => useRoomCameraStore.setState({ native: { ...native, cameras: ["peer"] }, controls: { ...controls, on: false } }));
    expect(flip()).toBeNull();
  });

  it("should leave the strip under a share, where a finger is bigger than the video", () => {
    useVoiceStore.setState({
      voiceStates: { ch: [state("me", "Me"), state("peer", "Peer")] }, watchingScreenShares: {},
    });
    render(<VoiceParticipantGrid />);
    expect(flip()).not.toBeNull();
    act(() => useVoiceStore.setState({ watchingScreenShares: { peer: true } }));
    expect(flip()).toBeNull();
  });

  it("should not be offered in a browser, which lists lenses instead", () => {
    nativeVoice.current = false;
    useRoomCameraStore.setState({ native: null });
    roomParticipants.current = [{ identity: "peer" }, { identity: "me", isLocal: true }];
    cameras.current = roomParticipants.current.map((participant) => ({ participant, publication: { isMuted: false } }));
    renderCall();
    expect(flip()).toBeNull();
  });
});
