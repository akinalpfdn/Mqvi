/**
 * The DM call's row is the voice room's row: the same controls in the same look, minus what a DM
 * call cannot do (mic picker mid-call, share quality). Its chat button opens the DM.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

let phone = false;
vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => phone, useIsTouch: () => false, useMediaQuery: () => false }));

import "../../i18n";
import P2PCallControls from "./P2PCallControls";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import type { DMChannelWithUser, P2PCall, User } from "../../types";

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

beforeEach(() => {
  phone = false;
  // Only the id is read here.
  useAuthStore.setState({ user: { id: "me" } as User });
  useP2PCallStore.setState({ activeCall: call, isMuted: false, isDeafened: false, isScreenSharing: false, isNativeVideo: false });
  // Only the fields the row reads.
  useDMStore.setState({ channels: [{ id: "dm1", other_user: { id: "azra", username: "azra", display_name: "Azracim" } }] as unknown as DMChannelWithUser[] });
  useUIStore.setState({
    panels: { p: { id: "p", tabs: [], activeTabId: null } },
    layout: { type: "leaf", panelId: "p" },
    activePanelId: "p",
    singleConversation: false,
  });
});

describe("the DM call's row", () => {
  it("should have the voice room's controls in the voice room's look", () => {
    const { container } = render(<P2PCallControls />);

    expect(container.querySelector(".vcb .vcb-inner.p2p-controls")).not.toBeNull();
    for (const name of ["Mute", "Deafen", "Screen Share", "Open chat", "Soundboard", "End Call"]) {
      expect(screen.getByRole("button", { name })).toHaveClass("p2p-ctrl-btn");
    }
  });

  it("offers soundboard under More on phones without unsupported media options", () => {
    phone = true;
    render(<P2PCallControls />);
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.getByRole("button", { name: "Soundboard" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Screen share options" })).not.toBeInTheDocument();
  });

  it("should mute and deafen the call", () => {
    const toggleMute = vi.fn();
    const toggleDeafen = vi.fn();
    useP2PCallStore.setState({ toggleMute, toggleDeafen });
    render(<P2PCallControls />);

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    fireEvent.click(screen.getByRole("button", { name: "Deafen" }));

    expect(toggleMute).toHaveBeenCalledTimes(1);
    expect(toggleDeafen).toHaveBeenCalledTimes(1);
  });

  it("should open the DM with the other party from its chat button", () => {
    render(<P2PCallControls />);

    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));

    const active = useUIStore.getState().panels.p;
    expect(active.tabs.find((t) => t.id === active.activeTabId)).toMatchObject({ type: "dm", channelId: "dm1" });
  });

  it("should show hang up alone while ringing, and decline the call with it", () => {
    const declineCall = vi.fn();
    useP2PCallStore.setState({ activeCall: { ...call, status: "ringing" }, declineCall });
    render(<P2PCallControls minimal />);

    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "End Call" }));

    expect(declineCall).toHaveBeenCalledWith("call1");
  });
});
