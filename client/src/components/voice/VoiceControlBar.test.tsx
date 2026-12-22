/**
 * The voice room's control bar acts and reads exactly like the sidebar's controls, and keeps out of
 * the way of a watched stream on a mouse-driven screen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { handleBack } from "../../utils/backStack";
import { DirectCallContext } from "./directCall";
import VoiceControlBar from "./VoiceControlBar";
import { useControlBarFloats } from "../../hooks/useControlBarFloats";
import UserBar from "../layout/UserBar";
import VoiceActionsProvider from "./VoiceActionsProvider";
import type { VoiceActions } from "../../hooks/useVoiceActions";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useSoundboardStore } from "../../stores/soundboardStore";
import type { P2PCall, User, VoiceState } from "../../types";

vi.mock("../soundboard/SoundboardPanel", () => ({ default: () => <div data-testid="soundboard-panel" /> }));

let hasMouse = true;
let isPhone = false;

function stubPointer() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("hover: hover") ? hasMouse : query.includes("max-width: 768px") ? isPhone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function voiceActions(overrides: Partial<VoiceActions> = {}): VoiceActions {
  return {
    toggleMute: () => useVoiceStore.setState((s) => ({ isMuted: !s.isMuted })),
    toggleDeafen: () => useVoiceStore.setState((s) => ({ isDeafened: !s.isDeafened })),
    toggleScreenShare: () => useVoiceStore.setState((s) => ({ isStreaming: !s.isStreaming })),
    leaveVoice: () => {},
    ...overrides,
  };
}

/** The bar as VoiceRoom places it. */
function RoomBar() {
  return <VoiceControlBar floats={useControlBarFloats()} />;
}

function renderRoomAndSidebar(actions = voiceActions()) {
  render(
    <VoiceActionsProvider value={actions}>
      <UserBar
        onToggleMute={actions.toggleMute}
        onToggleDeafen={actions.toggleDeafen}
        onToggleScreenShare={actions.toggleScreenShare}
        onDisconnect={actions.leaveVoice}
      />
      <RoomBar />
    </VoiceActionsProvider>
  );
}

function bar() {
  return screen.getByRole("toolbar", { name: "Voice controls" });
}

function watchedShare() {
  useVoiceStore.setState({
    voiceStates: { vc: [{ user_id: "bob", channel_id: "vc", is_streaming: true } as VoiceState] },
    watchingScreenShares: { bob: true },
  });
}

beforeEach(() => {
  hasMouse = true;
  isPhone = false;
  stubPointer();
  useAuthStore.setState({ user: { id: "alice", username: "alice" } as User });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    voiceTarget: { kind: "channel", channelId: "vc", serverId: "s" },
    isServerMuted: false,
    isServerDeafened: false,
    isMuted: false,
    isDeafened: false,
    isStreaming: false,
    isNativeCapturing: false,
    voiceStates: {},
    watchingScreenShares: {},
  });
  useP2PCallStore.setState({ activeCall: null, isMuted: false, isDeafened: false });
  useSoundboardStore.setState({ panelAnchor: null, sounds: [{ id: "s" }] as never });
});

afterEach(() => {
  act(() => useRoomCameraStore.setState({ controls: null }));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the voice room control bar", () => {
  it("keeps disconnect with the status and lets the sidebar select a camera without publishing", () => {
    const select = vi.fn();
    const toggle = vi.fn();
    const devices = [{ deviceId: "usb", label: "Desk camera" } as MediaDeviceInfo];
    useRoomCameraStore.setState({ controls: { on: false, busy: false, deviceId: "", devices, toggle, select } });
    const leaveVoice = vi.fn();
    renderRoomAndSidebar(voiceActions({ leaveVoice }));
    const panel = within(screen.getByText("Connected").closest<HTMLElement>(".ub-voice-row")!);
    expect(panel.queryByRole("button", { name: "Screen share options" })).toBeNull();
    expect(panel.queryByRole("combobox")).toBeNull();
    fireEvent.contextMenu(panel.getByRole("button", { name: "Toggle Camera" }));
    fireEvent.click(screen.getByRole("button", { name: "Desk camera" }));
    expect(select).toHaveBeenCalledWith("usb");
    expect(toggle).not.toHaveBeenCalled();
    const end = panel.getByRole("button", { name: "End Call" });
    expect(end.closest(".ub-voice-heading")).toHaveTextContent("Connected");
    fireEvent.click(end);
    expect(leaveVoice).toHaveBeenCalledOnce();
  });

  it("keeps only audio arrows in the desktop room and opens media choices without toggling", () => {
    const select = vi.fn();
    const toggle = vi.fn();
    const devices = [{ deviceId: "usb", label: "Desk camera" } as MediaDeviceInfo];
    useRoomCameraStore.setState({ controls: { on: false, busy: false, deviceId: "", devices, toggle, select } });
    const toggleScreenShare = vi.fn();
    renderRoomAndSidebar(voiceActions({ toggleScreenShare }));
    const room = within(bar());
    expect(room.getByRole("button", { name: "Microphone options" })).toBeEnabled();
    expect(room.getByRole("button", { name: "Output options" })).toBeEnabled();
    expect(room.queryByRole("combobox")).toBeNull();
    expect(room.queryByRole("button", { name: "Screen share options" })).toBeNull();

    const camera = room.getByRole("button", { name: "Toggle Camera" });
    fireEvent.contextMenu(camera);
    expect(camera).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Desk camera" }));
    expect(select).toHaveBeenCalledWith("usb");
    expect(camera).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveBeenCalled();

    const share = room.getByRole("button", { name: "Share Screen" });
    fireEvent.contextMenu(share);
    expect(share).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "1080p 30fps" })).toBeInTheDocument();
    expect(toggleScreenShare).not.toHaveBeenCalled();
  });

  it("keeps both camera buttons in place while connecting and shares their state", () => {
    renderRoomAndSidebar();
    const buttons = () => screen.getAllByRole("button", { name: "Toggle Camera" });
    const initial = buttons();
    expect(initial).toHaveLength(2);
    expect(initial[0].closest(".ub-voice-btns")).not.toBeNull();
    expect(bar().contains(initial[1])).toBe(true);
    initial.forEach((button) => expect(button).toBeDisabled());
    const toggle = vi.fn();
    const controls = { on: false, busy: false, deviceId: "", devices: [], toggle, select: vi.fn() };
    act(() => useRoomCameraStore.setState({ controls }));
    buttons().forEach((button, i) => {
      expect(button).toBe(initial[i]);
      expect(button).toBeEnabled();
    });
    fireEvent.click(initial[0]);
    expect(toggle).toHaveBeenCalledOnce();
    act(() => useRoomCameraStore.setState({ controls: { ...controls, on: true } }));
    initial.forEach((button) => expect(button).toHaveAttribute("aria-pressed", "true"));
  });

  it("should mute from the room and show it in both places", () => {
    renderRoomAndSidebar();

    fireEvent.click(screen.getAllByRole("button", { name: "Mute" })[1]);

    expect(screen.getAllByRole("button", { name: "Unmute" })).toHaveLength(2);
  });

  it("should deafen and share from the room like the sidebar does", () => {
    renderRoomAndSidebar();

    fireEvent.click(screen.getAllByRole("button", { name: "Deafen" })[1]);
    fireEvent.click(screen.getAllByRole("button", { name: "Share Screen" })[1]);

    expect(screen.getAllByRole("button", { name: "Undeafen" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Stop Sharing" })).toHaveLength(2);
  });

  it("should show the answered call's mic, not the channel's", () => {
    useP2PCallStore.setState({ activeCall: { id: "c", status: "active" } as P2PCall, isMuted: true });
    renderRoomAndSidebar();

    expect(screen.getAllByRole("button", { name: "Unmute" })).toHaveLength(2);
  });

  it("offers the soundboard in the LiveKit DM row and the ongoing call bar", () => {
    const call = { id: "c", status: "active", call_type: "voice" } as P2PCall;
    useP2PCallStore.setState({ activeCall: call });
    useVoiceStore.setState({ voiceTarget: { kind: "call", callId: call.id }, currentVoiceChannelId: null });
    const actions = voiceActions();
    render(
      <VoiceActionsProvider value={actions}>
        <UserBar onToggleMute={actions.toggleMute} onToggleDeafen={actions.toggleDeafen}
          onToggleScreenShare={actions.toggleScreenShare} onDisconnect={actions.leaveVoice} />
        <DirectCallContext.Provider value={call}><RoomBar /></DirectCallContext.Provider>
      </VoiceActionsProvider>
    );
    expect(screen.getAllByRole("button", { name: "Toggle Camera" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Soundboard" })).toHaveLength(2);
    fireEvent.click(within(bar()).getByRole("button", { name: "Soundboard" }));
    expect(screen.getByTestId("soundboard-panel")).toBeInTheDocument();
  });

  it("should leave the channel from the room", () => {
    const leaveVoice = vi.fn();
    renderRoomAndSidebar(voiceActions({ leaveVoice }));

    fireEvent.click(screen.getAllByRole("button", { name: "End Call" })[1]);

    expect(leaveVoice).toHaveBeenCalledTimes(1);
  });

  it("should open one soundboard, at the button last pressed", () => {
    renderRoomAndSidebar();
    const [sidebarButton, roomButton] = screen.getAllByRole("button", { name: "Soundboard" });

    fireEvent.click(roomButton);
    fireEvent.click(sidebarButton);

    expect(screen.getAllByTestId("soundboard-panel")).toHaveLength(1);
    expect(sidebarButton).toHaveAttribute("aria-expanded", "true");
    expect(roomButton).toHaveAttribute("aria-expanded", "false");
  });

  it("should close the soundboard when its own button is pressed again", () => {
    renderRoomAndSidebar();
    const roomButton = screen.getAllByRole("button", { name: "Soundboard" })[1];

    fireEvent.mouseDown(roomButton);
    fireEvent.click(roomButton);
    fireEvent.mouseDown(roomButton);
    fireEvent.click(roomButton);

    expect(screen.queryByTestId("soundboard-panel")).not.toBeInTheDocument();
  });
});

describe("the chat toggle in the control bar", () => {
  it("wakes the floating bar for a bounded unread badge and lets it hide again", () => {
    vi.useFakeTimers();
    render(<VoiceActionsProvider value={voiceActions()}>
      <VoiceControlBar floats chat={{ isOpen: false, onToggle: vi.fn() }} />
    </VoiceActionsProvider>);
    act(() => vi.advanceTimersByTime(3100));
    expect(bar()).toHaveClass("vcb-hidden");
    const ids = new Set(Array.from({ length: 101 }, (_, i) => String(i)));
    act(() => useVoiceMessageStore.setState({ unread: { channelId: "vc", ids } }));
    expect(bar()).not.toHaveClass("vcb-hidden");
    const button = screen.getByRole("button", { name: "Show voice chat" });
    expect(button).toHaveTextContent("99+");
    expect(button).toHaveAttribute("aria-description", "101 unread chat messages");
    act(() => vi.advanceTimersByTime(3100));
    expect(bar()).toHaveClass("vcb-hidden");
    act(() => useVoiceMessageStore.setState({ unread: null }));
  });

  it("should open and close the chat beside the room", () => {
    let isOpen = false;
    const onToggle = vi.fn(() => {
      isOpen = !isOpen;
    });
    const { rerender } = render(
      <VoiceActionsProvider value={voiceActions()}>
        <VoiceControlBar floats={false} chat={{ isOpen, onToggle }} />
      </VoiceActionsProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Show voice chat" }));
    rerender(
      <VoiceActionsProvider value={voiceActions()}>
        <VoiceControlBar floats={false} chat={{ isOpen, onToggle }} />
      </VoiceActionsProvider>
    );

    expect(screen.getByRole("button", { name: "Hide voice chat" })).toHaveAttribute("aria-pressed", "true");
  });

  it("should have no chat button where the room has no chat (phones)", () => {
    renderRoomAndSidebar();

    expect(screen.queryByRole("button", { name: "Show voice chat" })).not.toBeInTheDocument();
  });
});

describe("the control bar on a phone", () => {
  beforeEach(() => {
    isPhone = true;
    hasMouse = false;
  });

  function renderPhoneBar() {
    render(
      <VoiceActionsProvider value={voiceActions()}>
        <VoiceControlBar floats={false} chat={{ isOpen: false, onToggle: () => {} }} />
      </VoiceActionsProvider>
    );
  }

  it("shows server restrictions without overwriting the user's own mute preference", () => {
    useVoiceStore.setState({ isServerDeafened: true });
    renderPhoneBar();
    expect(screen.getByRole("button", { name: "Server Deafened" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Server Muted" })).toBeDisabled();
    act(() => useVoiceStore.setState({ isServerDeafened: false }));
    expect(screen.getByRole("button", { name: "Mute" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Deafen" })).toBeEnabled();
  });

  it("should fit the row: no option arrows, no soundboard, a more button instead", () => {
    renderPhoneBar();
    const toolbar = bar();

    expect(within(toolbar).queryByRole("button", { name: "Microphone options" })).not.toBeInTheDocument();
    expect(within(toolbar).queryByRole("button", { name: "Soundboard" })).not.toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Show voice chat" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "More options" })).toBeInTheDocument();
  });

  it("should reach the soundboard and the options through the more menu", () => {
    renderPhoneBar();

    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.getByRole("button", { name: "Microphone options" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Output options" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Screen share options" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Soundboard" }));
    expect(screen.getByTestId("soundboard-panel")).toBeInTheDocument();
  });

  it("should open an option as a page of the sheet, with a back button to the list", () => {
    renderPhoneBar();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    fireEvent.click(screen.getByRole("button", { name: "Screen share options" }));
    expect(screen.getByText("720p 30fps")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Microphone options" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Microphone options" })).toBeInTheDocument();
  });

  it("should step back from a page to the list, then close, with the Android back gesture", () => {
    renderPhoneBar();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("button", { name: "Soundboard" }));

    act(() => {
      handleBack();
    });
    expect(screen.getByRole("button", { name: "Microphone options" })).toBeInTheDocument();

    act(() => {
      handleBack();
    });
    expect(screen.getByRole("button", { name: "More options" })).toHaveAttribute("aria-expanded", "false");
  });

  it("should close the more menu with the Android back gesture", () => {
    renderPhoneBar();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));

    act(() => {
      handleBack();
    });

    expect(screen.getByRole("button", { name: "More options" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the control bar over a watched stream", () => {
  it("should stay in the layout and visible when nothing is being watched", () => {
    vi.useFakeTimers();
    renderRoomAndSidebar();

    act(() => vi.advanceTimersByTime(5000));

    expect(bar()).not.toHaveClass("vcb-floating");
    expect(bar()).not.toHaveClass("vcb-hidden");
  });

  it("should float over the stream, fade after 3 still seconds and return on a move", () => {
    vi.useFakeTimers();
    watchedShare();
    renderRoomAndSidebar();

    expect(bar()).toHaveClass("vcb-floating");
    act(() => vi.advanceTimersByTime(2900));
    expect(bar()).not.toHaveClass("vcb-hidden");
    act(() => vi.advanceTimersByTime(200));
    expect(bar()).toHaveClass("vcb-hidden");

    fireEvent.mouseMove(document);

    expect(bar()).not.toHaveClass("vcb-hidden");
  });

  it("should not fade while the pointer rests on it", () => {
    vi.useFakeTimers();
    watchedShare();
    renderRoomAndSidebar();

    fireEvent.mouseEnter(bar());
    act(() => vi.advanceTimersByTime(5000));

    expect(bar()).not.toHaveClass("vcb-hidden");
  });

  it("should not fade while one of its popups is open, with the pointer resting on the popup", async () => {
    vi.useFakeTimers();
    watchedShare();
    renderRoomAndSidebar();

    fireEvent.mouseEnter(bar());
    fireEvent.click(within(bar()).getByRole("button", { name: "Soundboard" }));
    // The pointer moves off the bar onto the soundboard panel, drawn outside it.
    fireEvent.mouseLeave(bar());
    await act(async () => {}); // the bar notices the open popup
    act(() => vi.advanceTimersByTime(5000));

    expect(bar()).not.toHaveClass("vcb-hidden");
  });

  it("should never float or fade on a touch screen", () => {
    hasMouse = false;
    vi.useFakeTimers();
    watchedShare();
    renderRoomAndSidebar();

    act(() => vi.advanceTimersByTime(5000));

    expect(bar()).not.toHaveClass("vcb-floating");
    expect(bar()).not.toHaveClass("vcb-hidden");
  });
});
