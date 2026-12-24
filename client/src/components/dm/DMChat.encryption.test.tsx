/** Message encryption is switched off: a conversation can be taken out of it, never put into it. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({ mobile: false }));
vi.mock("../../hooks/useMediaQuery", () => ({
  useIsMobile: () => view.mobile, useIsTouch: () => view.mobile, useMediaQuery: () => false, useIsTablet: () => false,
}));
const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => confirm }));
vi.mock("../../hooks/useChatContext", () => ({ useChatContext: () => ({ addFilesRef: { current: null } }) }));
vi.mock("../../stores/shared/chatEntrance", async (load) => ({
  ...await load<typeof import("../../stores/shared/chatEntrance")>(),
  whenChatVisible: (_id: string, run: () => void) => { run(); },
}));
vi.mock("./DMChatProvider", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../layout/PanelHeaderActions", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("../chat/MessageList", () => ({ default: () => null }));
vi.mock("../chat/MessageInput", () => ({ default: () => null }));
vi.mock("../chat/TypingIndicator", () => ({ default: () => null }));
vi.mock("../chat/SharedContent", () => ({ default: () => null }));
vi.mock("./DMCallButtons", () => ({ default: () => null }));
vi.mock("../../api/e2ee", async (load) => ({
  ...await load<typeof import("../../api/e2ee")>(), listUserDevices: vi.fn(async () => ({ success: true, data: [{}] })),
}));

import "../../i18n";
import DMChat from "./DMChat";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useChatLayoutStore } from "../../hooks/useNarrowChat";
import type { DMChannelWithUser, User } from "../../types";

const toggleE2EE = vi.fn(async () => true);
const markDMReadUpTo = vi.fn();
const ENABLE = "Enable End-to-End Encryption";
const DISABLE = "Disable End-to-End Encryption";

function open(encrypted: boolean) {
  useDMStore.setState({
    channels: [{ id: "d1", status: "accepted", e2ee_enabled: encrypted,
      other_user: { id: "bob", username: "bob" } } as DMChannelWithUser],
  });
  render(<DMChat channelId="d1" sendDMTyping={vi.fn()} />);
}

/** Each layout keeps the control somewhere else. */
const layouts = [
  { name: "desktop header", prepare: () => {}, reveal: () => {} },
  { name: "narrow column menu", prepare: () => useChatLayoutStore.setState({ isNarrow: true }),
    reveal: () => fireEvent.click(screen.getByTitle("More")) },
  { name: "phone menu", prepare: () => { view.mobile = true; },
    reveal: () => fireEvent.click(screen.getByLabelText("More")) },
];
const control = (label: string) => screen.queryByTitle(label) ?? screen.queryByText(label);

beforeEach(() => {
  view.mobile = false;
  vi.clearAllMocks();
  useChatLayoutStore.setState({ isNarrow: false });
  useAuthStore.setState({ user: { id: "me" } as User });
  useE2EEStore.setState({ initStatus: "noKeys", localDeviceId: null });
  useDMStore.setState({ toggleE2EE, markDMReadUpTo, messagesByChannel: { d1: [] } });
});
afterEach(cleanup);

describe.each(layouts)("encryption control in the $name", ({ prepare, reveal }) => {
  it("should not offer to turn encryption on", () => {
    prepare();
    open(false);
    reveal();
    expect(control("Pinned Messages")).not.toBeNull();
    expect(control(ENABLE)).toBeNull();
    expect(control(DISABLE)).toBeNull();
  });

  it("should still turn it off where it is on", async () => {
    prepare();
    open(true);
    reveal();
    await act(async () => { fireEvent.click(control(DISABLE)!); });
    expect(toggleE2EE).toHaveBeenCalledWith("d1", false);
  });
});

it("should mark the open conversation read again once the key check is over, keys or not", () => {
  useAppFocusStore.setState({ isForeground: true });
  useE2EEStore.setState({ initStatus: "initializing" });
  open(false);
  markDMReadUpTo.mockClear();
  act(() => useE2EEStore.setState({ initStatus: "noKeys" }));
  expect(markDMReadUpTo).toHaveBeenCalledWith("d1");
});
