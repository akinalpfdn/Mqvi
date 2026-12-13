import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../i18n";
import EmojiPickerPanel from "./EmojiPickerPanel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("focuses the emoji-mart search only on request and clears the filter on Back", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 300));
  const props = { docked: true, onSelect: vi.fn(), onClose: vi.fn() };
  const { container, rerender } = render(<EmojiPickerPanel {...props} />);
  const root = container.querySelector("em-emoji-picker")!.shadowRoot!;
  const input = await waitFor(() => {
    const field = root.querySelector<HTMLInputElement>('input[type="search"]');
    expect(field).toBeTruthy();
    return field!;
  });
  expect(root.activeElement).not.toBe(input);
  rerender(<EmojiPickerPanel {...props} searching />);
  expect(root.activeElement).toBe(input);
  fireEvent.input(input, { target: { value: "smile" } });
  await waitFor(() => expect(root.querySelector(".search .delete")).toBeTruthy());
  rerender(<EmojiPickerPanel {...props} />);
  expect(input.value).toBe("");
  expect(root.activeElement).not.toBe(input);
  await waitFor(() => expect(root.querySelector(".search .delete")).toBeNull());
});
