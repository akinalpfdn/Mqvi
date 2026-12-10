/**
 * A phone header's ⋮ drops its actions down under itself; picking one runs it and closes the
 * menu, and the back gesture closes it too.
 */
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "../../i18n";
import MobileOverflowMenu from "./MobileOverflowMenu";
import { handleBack } from "../../utils/backStack";

function renderMenu(onPins = vi.fn()) {
  render(<MobileOverflowMenu actions={[{ key: "pins", label: "Pinned Messages", onSelect: onPins }]} />);
  return onPins;
}

describe("MobileOverflowMenu", () => {
  it("should run the picked action and close", () => {
    const onPins = renderMenu();

    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));

    expect(onPins).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Pinned Messages" })).not.toBeInTheDocument();
  });

  it("should open as a dropdown, not a bottom sheet", () => {
    renderMenu();

    fireEvent.click(screen.getByRole("button", { name: "More" }));

    expect(document.querySelector(".ctx-menu-anchored")).not.toBeNull();
    expect(document.querySelector(".mobile-bottom-sheet")).toBeNull();
  });

  it("should close on a second tap of ⋮", async () => {
    renderMenu();
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    // The outside-press listener is added a frame after opening.
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

    // A tap is a mousedown and then a click on the same button.
    fireEvent.mouseDown(more);
    fireEvent.click(more);

    expect(screen.queryByRole("button", { name: "Pinned Messages" })).not.toBeInTheDocument();
  });

  it("should still close on a press outside", async () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("button", { name: "Pinned Messages" })).not.toBeInTheDocument();
  });

  it("should close with the Android back gesture", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "More" }));

    act(() => {
      handleBack();
    });

    expect(screen.queryByRole("button", { name: "Pinned Messages" })).not.toBeInTheDocument();
  });
});
