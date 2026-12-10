/**
 * The stream focus offer is shown in the toast stack at the bottom right, with or without toasts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../api/preferences", () => ({
  getPreferences: vi.fn(async () => ({ data: { data: {} } })),
  updatePreferences: vi.fn(async () => ({})),
}));

import ToastContainer from "./ToastContainer";
import { useToastStore } from "../../stores/toastStore";
import { useStreamFocusStore } from "../../stores/streamFocusStore";

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  useStreamFocusStore.setState({ isHintVisible: false, isHintClosedForSession: false });
});

describe("the toast stack", () => {
  it("should render nothing with no toasts and no offer", () => {
    const { container } = render(<ToastContainer />);

    expect(container).toBeEmptyDOMElement();
  });

  it("should show the stream focus offer on its own, and close it for the session", () => {
    useStreamFocusStore.setState({ isHintVisible: true });
    render(<ToastContainer />);

    expect(screen.getByText("Close the side panels automatically while you watch a stream?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(useStreamFocusStore.getState().isHintVisible).toBe(false);
    expect(useStreamFocusStore.getState().isHintClosedForSession).toBe(true);
  });
});
