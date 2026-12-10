/**
 * A view's header buttons render at the right end of its own panel's tab row — there is no header
 * row under the tabs any more.
 */
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { useState } from "react";
import PanelHeaderActions from "./PanelHeaderActions";
import { PanelActionsSlotContext } from "../../hooks/usePanelActionsSlot";

function Panel({ name }: { name: string }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <section aria-label={name}>
      <div role="toolbar" aria-label={`${name} tabs`} ref={setSlot} />
      <PanelActionsSlotContext.Provider value={slot}>
        <PanelHeaderActions>
          <button type="button">{name} pins</button>
        </PanelHeaderActions>
      </PanelActionsSlotContext.Provider>
    </section>
  );
}

describe("PanelHeaderActions", () => {
  it("should put a view's buttons in its own panel's tab row", () => {
    render(
      <>
        <Panel name="left" />
        <Panel name="right" />
      </>
    );

    expect(within(screen.getByRole("toolbar", { name: "left tabs" })).getByRole("button")).toHaveTextContent("left pins");
    expect(within(screen.getByRole("toolbar", { name: "right tabs" })).getByRole("button")).toHaveTextContent("right pins");
  });

  it("should render nothing outside a panel", () => {
    render(
      <PanelHeaderActions>
        <button type="button">orphan</button>
      </PanelHeaderActions>
    );

    expect(screen.queryByRole("button", { name: "orphan" })).not.toBeInTheDocument();
  });
});
