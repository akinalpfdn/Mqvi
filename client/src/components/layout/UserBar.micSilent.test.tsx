/**
 * The user bar tells the user when the call's mic stayed silent after being reopened (a headset taken
 * out and put back), and reopens it on a click.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import UserBar from "./UserBar";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useMicSilenceStore } from "../../stores/micSilenceStore";
import type { User } from "../../types";

function renderBar() {
  render(<UserBar onToggleMute={() => {}} onToggleDeafen={() => {}} onToggleScreenShare={() => {}} onDisconnect={() => {}} />);
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: "alice", username: "alice" } as User });
  useVoiceStore.setState({ currentVoiceChannelId: "vc" });
  useMicSilenceStore.setState({ isSilent: false, reconnect: null });
});

describe("the silent mic notice", () => {
  it("should not show while the mic has sound", () => {
    renderBar();

    expect(screen.queryByText("No sound")).not.toBeInTheDocument();
  });

  it("should show when the mic stayed silent, and reopen it on a click", () => {
    const reconnect = vi.fn();
    useMicSilenceStore.setState({ isSilent: true, reconnect });
    renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(screen.getByText("No sound")).toBeInTheDocument();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });
});
