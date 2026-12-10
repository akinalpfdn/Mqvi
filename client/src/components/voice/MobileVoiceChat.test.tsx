/**
 * On a phone the voice channel chat opens as a full-height panel; it closes from its own button and
 * from the Android back gesture.
 */
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("./VoiceChatProvider", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../chat/MessageList", () => ({ default: () => <div data-testid="messages" /> }));
vi.mock("../chat/MessageInput", () => ({ default: () => <textarea aria-label="message" /> }));

import "../../i18n";
import MobileVoiceChat from "./MobileVoiceChat";
import { handleBack } from "../../utils/backStack";

describe("the phone voice chat panel", () => {
  it("should show the channel's chat under its name", () => {
    render(<MobileVoiceChat channelId="vc" channelName="General Voice" onClose={() => {}} />);

    expect(screen.getByRole("dialog", { name: "General Voice" })).toBeInTheDocument();
    expect(screen.getByTestId("messages")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "message" })).toBeInTheDocument();
  });

  it("should close from its button", () => {
    const onClose = vi.fn();
    render(<MobileVoiceChat channelId="vc" channelName="General Voice" onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("should close with the Android back gesture", () => {
    const onClose = vi.fn();
    render(<MobileVoiceChat channelId="vc" channelName="General Voice" onClose={onClose} />);

    act(() => {
      handleBack();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
