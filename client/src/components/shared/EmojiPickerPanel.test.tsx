import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import EmojiPickerPanel from "./EmojiPickerPanel";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("focuses the emoji-mart search only on request and clears the filter on Back", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 300));
  const props = { docked: true as const, onSelect: vi.fn(), onClose: vi.fn() };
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

it.each(["en", "tr"])("should have its content before the first paint, asking no other server for its texts (%s)", async (language) => {
  const request = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  await i18n.changeLanguage(language);
  // Only what runs before the browser gets to paint: no timer, no frame, no network answer.
  vi.useFakeTimers();
  try {
    render(<EmojiPickerPanel column onSelect={vi.fn()} onClose={vi.fn()} />);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(document.querySelector("em-emoji-picker")!.shadowRoot!.querySelector("#root")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    await i18n.changeLanguage("en");
  }
});

describe("the button that opened it", () => {
  /** In the chat column the button and the picker share a wrapper; elsewhere the place says which button it is. */
  function Place({ column }: { column: boolean }) {
    const [isOpen, setIsOpen] = useState(false);
    const toggle = useRef<HTMLButtonElement>(null);
    const props = { onSelect: vi.fn(), onClose: () => setIsOpen(false) };
    return <>
      <div>
        <button ref={toggle} onClick={() => setIsOpen((open) => !open)}><svg data-testid="icon" /></button>
        {isOpen && column && <EmojiPickerPanel {...props} column />}
      </div>
      {isOpen && !column && <div><EmojiPickerPanel {...props} toggle={toggle} /></div>}
      <p>elsewhere</p>
    </>;
  }
  const press = (el: Element) => { fireEvent.mouseDown(el); fireEvent.click(el); };
  const isOpen = () => !!document.querySelector(".emoji-picker");
  function open(column: boolean) {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    render(<Place column={column} />);
    press(screen.getByTestId("icon"));
    act(() => { vi.advanceTimersByTime(0); });
    expect(isOpen()).toBe(true);
  }

  it.each([true, false])("should close it on a second press (in the chat column: %s)", (column) => {
    open(column);
    press(screen.getByTestId("icon"));
    expect(isOpen()).toBe(false);
  });

  it.each([true, false])("should not keep it open for a press anywhere else (in the chat column: %s)", (column) => {
    open(column);
    fireEvent.mouseDown(screen.getByText("elsewhere"));
    expect(isOpen()).toBe(false);
  });
});
