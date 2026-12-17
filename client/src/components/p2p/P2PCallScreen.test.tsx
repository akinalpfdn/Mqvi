import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "../../i18n";
import P2PCallScreen from "./P2PCallScreen";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import type { P2PCall, User } from "../../types";

vi.mock("../voice/VoiceRoom", () => ({ default: () => <div>LiveKit room</div> }));

const call: P2PCall = {
  id: "call1",
  caller_id: "me",
  caller_username: "me",
  caller_display_name: null,
  caller_avatar: null,
  receiver_id: "azra",
  receiver_username: "azra",
  receiver_display_name: "Azracim",
  receiver_avatar: null,
  call_type: "voice",
  status: "active",
  created_at: "2026-12-10T00:00:00Z",
};

describe("DM call screen", () => {
  it("shows only cancellation while ringing, then hands off to the room", () => {
    const declineCall = vi.fn();
    useAuthStore.setState({ user: { id: "me" } as User });
    useP2PCallStore.setState({ activeCall: { ...call, status: "ringing" }, declineCall });
    render(<P2PCallScreen />);
    fireEvent.click(screen.getByRole("button", { name: "End Call" }));
    expect(declineCall).toHaveBeenCalledWith(call.id);
    act(() => useP2PCallStore.setState({ activeCall: call }));
    expect(screen.getByText("LiveKit room")).toBeInTheDocument();
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});
