import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import en from "../../i18n/locales/en/welcome.json";
import { desktopStory } from "./desktopStory";
import { phoneStory } from "./phoneStory";
import { OPENING, type Frame, type StoryPlan } from "./story";
import type { Story } from "./useStory";
import WelcomeMobilePage from "./WelcomeMobilePage";
import WelcomePage from "./WelcomePage";

let story: Story;
vi.mock("./useStory", async (original) => ({ ...await original<typeof import("./useStory")>(), useStory: () => story }));

function at({ frames }: StoryPlan, index: number): Story {
  return { frame: frames[index], before: frames[Math.max(0, index - 1)], index, head: { share: 0.5, subscribe: () => () => {} } };
}
const page = (Page: () => React.ReactNode) => <MemoryRouter><Page /></MemoryRouter>;

beforeAll(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

describe.each([
  ["WelcomePage", WelcomePage, desktopStory, ".welcome-app", ".welcome-phone"],
  ["WelcomeMobilePage", WelcomeMobilePage, phoneStory, ".welcome-phone", ".welcome-app"],
] as const)("%s", (_, Page, plan, home, other) => {
  beforeEach(() => { story = at(plan, OPENING); });

  it("should open on the app itself, with no other call than the top bar's", () => {
    const { container } = render(page(Page));
    expect(container.querySelector(home)).toHaveAttribute("data-away", "false");
    expect(container.querySelector(".welcome-words")).toHaveAttribute("data-away", "true");
    expect(container.querySelector(".welcome-bar a[href='/register']")).toBeInTheDocument();
    expect(container.querySelector(".welcome-bar a[href='/login']")).toBeInTheDocument();
  });

  it.each(plan.chapters)("should draw the %s chapter with something under every press", (chapter) => {
    const missing: Frame["spot"][] = [];
    const pictures = plan.frames.map((_frame, index) => index).filter((index) => plan.chapterAt(index) === chapter);
    story = at(plan, pictures[0]);
    const view = render(page(Page));
    for (const index of pictures) {
      story = at(plan, index);
      view.rerender(page(Page));
      const { spot, isPressed } = plan.frames[index];
      if (isPressed && !view.container.querySelector(`[data-spot="${spot}"], #spot-${spot}`)) missing.push(spot);
    }
    expect(missing).toEqual([]);
  });

  it("should give screen readers the whole conversation", () => {
    render(page(Page));
    const lines = within(screen.getAllByRole("list").find((list) => list.className === "welcome-unseen")!).getAllByRole("listitem");
    expect(lines).toHaveLength(plan.lines.length);
    expect(lines[0]).toHaveTextContent(`${en.friend}: ${en.lines.arrived}`);
  });

  it("should keep the drawn apps out of reach until the invitation", () => {
    const { container, unmount } = render(page(Page));
    expect(container.querySelector(home)).toHaveAttribute("inert");
    expect(container.querySelector(other)).toHaveAttribute("inert");
    expect(container.querySelector(".invite-card")).toBeNull();
    unmount();

    story = at(plan, plan.frames.length - 1);
    const end = render(page(Page)).container;
    const link = end.querySelector(`${other} .invite-card a`)!;
    expect(end.querySelector(other)).toHaveAttribute("aria-hidden", "false");
    expect(link).toHaveAttribute("href", "/invite/85ba1d77986b2185");
    expect(link.closest("[inert]")).toBeNull();
    expect(end.querySelector(home)).toHaveAttribute("inert");
  });

  it("should colour only its own page when the theme changes", () => {
    const before = document.documentElement.getAttribute("style");
    story = at(plan, plan.frames.findIndex(({ theme }) => theme === "obsidianRose"));
    render(page(Page));
    expect(screen.getByRole("main").style.getPropertyValue("--primary")).not.toBe("");
    expect(document.documentElement.getAttribute("style")).toBe(before);
  });
});
