/**
 * On a phone the voice chat has no card of its own, so the room under it is taken out while it is
 * open (CSS: .voice-room.mobile-chat-open > .voice-room-content { display:none }).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const isMobile = vi.hoisted(() => ({ value: true }));

vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => isMobile.value }));
vi.mock("../../hooks/useControlBarFloats", () => ({ useControlBarFloats: () => false }));
vi.mock("./VoiceParticipantGrid", () => ({ default: () => <div data-testid="grid" /> }));
vi.mock("./VoiceConnectionStatus", () => ({ default: () => null }));
vi.mock("./ScreenShareView", () => ({ default: () => null }));
vi.mock("../chat/MessageList", () => ({ default: () => <div data-testid="messages" /> }));
vi.mock("../chat/MessageInput", () => ({ default: () => null }));
vi.mock("./VoiceControlBar", () => ({
  default: ({ chat }: { chat: { onToggle: () => void } }) => (
    <button type="button" onClick={chat.onToggle}>
      toggle chat
    </button>
  ),
}));

import "../../i18n";
import VoiceRoom from "./VoiceRoom";
import { useVoiceStore } from "../../stores/voiceStore";

function room(container: HTMLElement): Element {
  // The room's root is the element the CSS rule keys on.
  const el = container.querySelector(".voice-room");
  if (!el) throw new Error("voice room not rendered");
  return el;
}

describe("the voice room under the phone chat", () => {
  beforeEach(() => {
    isMobile.value = true;
    useVoiceStore.setState({ livekitUrl: "wss://lk", livekitToken: "token", currentVoiceChannelId: "vc" });
  });

  it("should take the room out while the phone chat is open and bring it back when it closes", () => {
    const { container } = render(<VoiceRoom />);
    expect(room(container)).not.toHaveClass("mobile-chat-open");

    fireEvent.click(screen.getByRole("button", { name: "toggle chat" }));
    expect(room(container)).toHaveClass("mobile-chat-open");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(room(container)).not.toHaveClass("mobile-chat-open");
  });

  it("closes the old room chat on a channel move", () => {
    render(<VoiceRoom />);
    fireEvent.click(screen.getByRole("button", { name: "toggle chat" }));
    act(() => useVoiceStore.setState({ currentVoiceChannelId: "moved" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("grid")).toBeInTheDocument();
  });

  it("should keep the room beside the chat on a wide screen", () => {
    isMobile.value = false;
    const { container } = render(<VoiceRoom />);

    fireEvent.click(screen.getByRole("button", { name: "toggle chat" }));

    expect(room(container)).toHaveClass("split");
    expect(room(container)).not.toHaveClass("mobile-chat-open");
  });
});
