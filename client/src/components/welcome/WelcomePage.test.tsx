import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import en from "../../i18n/locales/en/welcome.json";
import { CHAPTERS, chapterAt, FRAMES, LINES, OPENING, type Frame } from "./story";
import type { Story } from "./useStory";
import WelcomePage from "./WelcomePage";

let story: Story;
vi.mock("./useStory", async (original) => ({ ...await original<typeof import("./useStory")>(), useStory: () => story }));

function at(index: number): Story {
  return { frame: FRAMES[index], before: FRAMES[Math.max(0, index - 1)], index, head: { share: 0.5, subscribe: () => () => {} } };
}
const show = () => render(<MemoryRouter><WelcomePage /></MemoryRouter>);

beforeAll(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
beforeEach(() => { story = at(OPENING); });

describe("WelcomePage", () => {
  it("should open on the whole app, with no other call than the top bar's", () => {
    const { container } = show();
    expect(container.querySelector(".welcome-app")).toHaveAttribute("data-away", "false");
    expect(container.querySelector(".welcome-words")).toHaveAttribute("data-away", "true");
    expect(container.querySelector(".welcome-bar a[href='/register']")).toBeInTheDocument();
  });

  it.each(CHAPTERS)("should draw the %s chapter with something under every press", (chapter) => {
    const missing: Frame["spot"][] = [];
    const pictures = FRAMES.map((_, index) => index).filter((index) => chapterAt(index) === chapter);
    story = at(pictures[0]);
    const view = show();
    for (const index of pictures) {
      story = at(index);
      view.rerender(<MemoryRouter><WelcomePage /></MemoryRouter>);
      const { spot, isPressed } = FRAMES[index];
      if (isPressed && !view.container.querySelector(`[data-spot="${spot}"], #spot-${spot}`)) missing.push(spot);
    }
    expect(missing).toEqual([]);
  });

  it("should give screen readers the whole conversation", () => {
    show();
    const lines = within(screen.getAllByRole("list").find((list) => list.className === "welcome-unseen")!).getAllByRole("listitem");
    expect(lines).toHaveLength(Object.keys(LINES).length);
    expect(lines[0]).toHaveTextContent(`${en.friend}: ${en.lines.arrived}`);
  });

  it("should keep the drawn app out of reach until the invitation", () => {
    const { container, unmount } = show();
    expect(container.querySelector(".welcome-app")).toHaveAttribute("inert");
    expect(container.querySelector(".invite-card")).toBeNull();
    unmount();

    story = at(FRAMES.length - 1);
    const end = show().container;
    expect(end.querySelector(".welcome-phone")).toHaveAttribute("aria-hidden", "false");
    expect(end.querySelector(".invite-card")).not.toHaveAttribute("inert");
    expect(end.querySelector(".invite-card a")).toHaveAttribute("href", "/invite/85ba1d77986b2185");
  });

  it("should colour only its own page when the theme changes", () => {
    const before = document.documentElement.getAttribute("style");
    story = at(FRAMES.findIndex(({ theme }) => theme === "obsidianRose"));
    show();
    expect(screen.getByRole("main").style.getPropertyValue("--primary")).not.toBe("");
    expect(document.documentElement.getAttribute("style")).toBe(before);
  });
});
