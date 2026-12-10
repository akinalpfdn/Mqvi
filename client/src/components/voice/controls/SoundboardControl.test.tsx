/**
 * The soundboard panel sits above its button and inside the screen. Its sounds load after it opens
 * and it grows upwards, so it is placed again whenever its size changes, not only when it mounts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../soundboard/SoundboardPanel", () => ({ default: () => <div data-testid="soundboard-panel" /> }));

import "../../../i18n";
import SoundboardControl from "./SoundboardControl";
import { useSoundboardStore } from "../../../stores/soundboardStore";
import { ResizeObserverStub } from "../../../test/resizeObserverStub";

function box(top: number, height: number): DOMRect {
  return { top, left: 20, right: 60, bottom: top + height, width: 40, height, x: 20, y: top, toJSON: () => ({}) } as DOMRect;
}

beforeEach(() => {
  ResizeObserverStub.reset();
  useSoundboardStore.setState({ panelAnchor: null });
});

describe("the soundboard panel's place", () => {
  it("should move down to stay on screen when it grows after opening", () => {
    render(<SoundboardControl variant="room" />);
    const button = screen.getByRole("button", { name: "Soundboard" });
    // A button high on the screen, as in the voice room's top half.
    button.getBoundingClientRect = () => box(200, 40);

    let panelHeight = 100;
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains("sb-float-popup") ? box(0, panelHeight) : original.call(this);
    };
    try {
      fireEvent.click(button);
      const panel = document.querySelector(".sb-float-popup") as HTMLElement;
      expect(panel.style.top).toBe("194px"); // fits above the button

      panelHeight = 400; // the sounds arrived
      act(() => ResizeObserverStub.flush());

      expect(panel.style.top).toBe("408px"); // pushed down so its top stays on screen
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
});
