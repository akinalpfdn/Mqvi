/**
 * On a phone the voice channel chat opens as a full-height panel; it closes from its own button and
 * from the Android back gesture.
 */
import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../chat/MessageList", () => ({ default: () => <div data-testid="messages" /> }));
vi.mock("../chat/MessageInput", () => ({ default: () => <textarea aria-label="message" /> }));

import "../../i18n";
import VoiceChatPanel from "./VoiceChatPanel";
import { useVoiceMessageStore } from "../../stores/voiceMessageStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useSettingsStore } from "../../stores/settingsStore";
import type { VoiceMessage } from "../../types";
import { handleBack } from "../../utils/backStack";

const history = vi.hoisted(() => vi.fn());
vi.mock("../../api/voiceMessages", () => ({ listVoiceMessages: history }));
const chat = useVoiceMessageStore.getState;
const message = (id: string) => ({ id, channel_id: "vc", session_id: "room" }) as VoiceMessage;
const page = { success: true, data: { session_id: "room", messages: [], before: "" } };

beforeEach(() => {
  useVoiceMessageStore.setState(useVoiceMessageStore.getInitialState());
  useAppFocusStore.setState({ isForeground: true });
  history.mockResolvedValue(page);
});

it.each([true, false])("acknowledges only a visible conversation and stops on unmount (phone: %s)", async (mobile) => {
  chat().noteArrival(message("first"));
  const view = render(<VoiceChatPanel mobile={mobile} channelId="vc" channelName="Lobby" onClose={vi.fn()} />);
  expect(chat().unread?.ids.size).toBe(1);
  await act(async () => { await chat().sessions.vc.loading; });
  expect(chat().unread?.ids.size).toBe(0);
  act(() => { chat().noteArrival(message("visible")); });
  expect(chat().unread?.ids.size).toBe(0);
  act(() => useAppFocusStore.getState().setForeground(false));
  act(() => { chat().noteArrival(message("background")); });
  expect(chat().unread?.ids.size).toBe(1);
  act(() => useSettingsStore.setState({ isOpen: true }));
  act(() => useAppFocusStore.getState().setForeground(true));
  expect(chat().unread?.ids.size).toBe(1);
  act(() => useSettingsStore.setState({ isOpen: false }));
  expect(chat().unread?.ids.size).toBe(0);
  view.unmount();
  chat().noteArrival(message("hidden"));
  expect(chat().unread?.ids.size).toBe(1);
});

it("preserves the badge after a failed initial fetch until a retry succeeds", async () => {
  history.mockResolvedValueOnce({ success: false });
  chat().noteArrival(message("first"));
  render(<VoiceChatPanel mobile channelId="vc" channelName="Lobby" onClose={vi.fn()} />);
  await act(async () => { await chat().sessions.vc.loading; });
  expect(chat().unread?.ids.size).toBe(1);
  await act(async () => { await chat().load("vc"); });
  expect(chat().unread?.ids.size).toBe(0);
});

describe("the phone voice chat panel", () => {
  async function openChat() {
    const onClose = vi.fn();
    render(<VoiceChatPanel mobile channelId="vc" channelName="General Voice" onClose={onClose} />);
    await act(async () => { await chat().sessions.vc.loading; });
    return onClose;
  }

  it("should show the channel's chat under its name", async () => {
    await openChat();

    expect(screen.getByRole("dialog", { name: "General Voice" })).toBeInTheDocument();
    expect(screen.getByTestId("messages")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "message" })).toBeInTheDocument();
  });

  it("should close from its button", async () => {
    const onClose = await openChat();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("should close with the Android back gesture", async () => {
    const onClose = await openChat();

    act(() => {
      handleBack();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
