/**
 * The toast stack at the bottom right, and what App puts at its head (the stream focus offer).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

import ToastContainer from "./ToastContainer";
import { useToastStore } from "../../stores/toastStore";

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
});

describe("the toast stack", () => {
  it("should render nothing with no toasts and nothing at its head", () => {
    const { container } = render(<ToastContainer />);

    expect(container).toBeEmptyDOMElement();
  });

  it("should show what it is given at its head, with no toasts", () => {
    render(<ToastContainer leading={<div role="status">offer</div>} />);

    expect(screen.getByRole("status")).toHaveTextContent("offer");
  });
});
