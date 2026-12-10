/** The one-time stream focus offer, shown at the head of the toast stack. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../api/preferences", () => ({
  getPreferences: vi.fn(async () => ({ data: { data: {} } })),
  updatePreferences: vi.fn(async () => ({})),
}));

import "../../i18n";
import StreamFocusHint from "./StreamFocusHint";
import { useStreamFocusStore } from "../../stores/streamFocusStore";

beforeEach(() => {
  useStreamFocusStore.setState({ isHintVisible: false, isHintClosedForSession: false });
});

describe("the stream focus offer", () => {
  it("should close for the session with its close button", () => {
    useStreamFocusStore.setState({ isHintVisible: true });
    render(<StreamFocusHint />);

    expect(screen.getByText("Close the side panels automatically while you watch a stream?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);
    expect(useStreamFocusStore.getState().isHintClosedForSession).toBe(true);
  });
});
