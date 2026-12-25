import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import en from "../../i18n/locales/en/welcome.json";
import { INFO, INFO_IDS } from "./infoChats";
import { desktopStory } from "./desktopStory";
import { phoneStory } from "./phoneStory";
import { OPENING, type Frame, type StoryPlan } from "./story";
import { sceneAt, settledAt, type Scene } from "./scenes";
import type { ScrolledStory } from "./useStory";
import LanguageButton from "./LanguageButton";
import WelcomeMobilePage from "./WelcomeMobilePage";
import WelcomePage from "./WelcomePage";

let story: ScrolledStory;
const skip = vi.fn();
const PART = 15;
/** The friend has written, and the conversations are listed beside or under that. */
const LIST_AT = OPENING;
vi.mock("./useStory", async (original) => ({ ...await original<typeof import("./useStory")>(), useStory: () => story }));

function at({ frames }: StoryPlan, index: number): ScrolledStory {
  return { frame: frames[index], before: frames[Math.max(0, index - 1)], index, head: { share: 0.5, subscribe: () => () => {} }, skip };
}
const page = (Page: () => React.ReactNode) => <MemoryRouter><Page /></MemoryRouter>;

/** Neither inert parts nor the layout exist in jsdom: the click lands on the stage and the page asks what is there. */
function clickOn(stage: Element, target: Element) {
  document.elementFromPoint = () => target;
  fireEvent.click(stage);
}

beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  await i18n.changeLanguage("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

describe.each([
  ["WelcomePage", WelcomePage, desktopStory, ".welcome-app", ".welcome-phone"],
  ["WelcomeMobilePage", WelcomeMobilePage, phoneStory, ".welcome-phone", ".welcome-app"],
] as const)("%s", (_, Page, plan, home, other) => {
  beforeEach(() => {
    skip.mockClear();
    story = at(plan, OPENING);
  });

  it("should open on the app itself, with no other call than the top bar's", () => {
    const { container } = render(page(Page));
    expect(container.querySelector(home)).toHaveAttribute("data-away", "false");
    expect(container.querySelector(".welcome-words")).toHaveAttribute("data-away", "true");
    expect(container.querySelector(".welcome-bar a[href='/register']")).toBeInTheDocument();
    expect(container.querySelector(".welcome-bar a[href='/login']")).toBeInTheDocument();
  });

  // A few pictures at a time: all of them in one test take longer than a test may on a busy machine.
  it.each(plan.frames.map((_frame, index) => index).filter((index) => index % PART === 0))("should have something under every press from picture %i on", (first) => {
    const missing: Frame["spot"][] = [];
    story = at(plan, first);
    const view = render(page(Page));
    plan.frames.slice(first, first + PART).forEach(({ spot, isPressed }, index) => {
      story = at(plan, first + index);
      view.rerender(page(Page));
      if (isPressed && !view.container.querySelector(`[data-spot="${spot}"], #spot-${spot}`)) missing.push(spot);
    });
    expect(missing).toEqual([]);
  });

  it("should invite to sign up when a click takes an account", () => {
    const { container } = render(page(Page));
    const notice = container.querySelector("dialog")!;
    const stage = container.querySelector(".welcome-stage")!;
    const sleeping = container.querySelectorAll("[inert]").length;

    clickOn(stage, container.querySelector(home)!);
    expect(notice.open).toBe(false);
    clickOn(stage, container.querySelector(`${home} :is(.composer-attach, .phone-nav [data-spot="phone-friends"])`)!);
    expect(notice.open).toBe(true);
    expect(notice.querySelector("a[href='/register']")).toHaveTextContent(en.signUp);
    expect(container.querySelectorAll("[inert]")).toHaveLength(sleeping);

    fireEvent.click(within(notice).getByText(en.demo.stay));
    expect(notice.open).toBe(false);
  });

  it("should take the visitor to the scene a drawn button stands for", () => {
    const scene: Scene = home === ".welcome-app" ? "servers" : "phone-servers";
    const { container } = render(page(Page));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(`${home} [data-go="why"]`)!);
    clickOn(stage, container.querySelector(`${home} :is(#spot-${scene}, [data-spot="${scene}"])`)!);
    const index = sceneAt(plan, OPENING, scene)!;
    expect(skip).toHaveBeenCalledExactlyOnceWith(plan.startOf(index), settledAt(plan, index));
    expect(stage).not.toHaveAttribute("data-view");
    expect(container.querySelector("dialog")!.open).toBe(false);
  });

  it("should do nothing for a button the story has no scene for", () => {
    const { container } = render(page(Page));
    clickOn(container.querySelector(".welcome-stage")!, container.querySelector(`${home} :is(.members-fab, .phone-pref-profile, .phone-home h1)`)!);
    expect(skip).not.toHaveBeenCalled();
    expect(container.querySelector("dialog")!.open).toBe(false);
  });

  it.each(INFO_IDS)("should open the %s conversation whole, and go back to the friend", (id) => {
    story = at(plan, LIST_AT);
    const { container } = render(page(Page));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(`${home} [data-go="${id}"]`)!);

    const log = within(container.querySelector<HTMLElement>(home)!).getByRole("log", { name: en.info[id].title });
    expect(stage).toHaveAttribute("data-view", id);
    expect(log.closest("[inert]")).toBeNull();
    expect(log.querySelectorAll(".msg-body").length).toBeGreaterThanOrEqual(id === "releases" ? 5 : INFO[id].length);
    expect(log).not.toHaveTextContent("info.");
    expect(container.querySelector("dialog")!.open).toBe(false);

    fireEvent.click(container.querySelector(".welcome-info-end button")!);
    expect(stage).not.toHaveAttribute("data-view");
    expect(container.querySelector(`${home} [data-go="${id}"] .ch-tree-badge`)).toBeNull();
  });

  it("should try a theme on the page in a conversation, and give the story its own back", () => {
    story = at(plan, LIST_AT);
    const { container } = render(page(Page));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(`${home} [data-go="features"]`)!);
    fireEvent.click(container.querySelectorAll(".welcome-art-themes button")[2]);
    expect(stage).toHaveAttribute("data-theme", "aurora");
    fireEvent.click(container.querySelector(".welcome-info-end button")!);
    expect(stage).toHaveAttribute("data-theme", "midnight");
  });

  it("should lead from one conversation to another, and to an account", () => {
    story = at(plan, LIST_AT);
    const { container } = render(page(Page));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(`${home} [data-go="why"]`)!);
    expect(container.querySelector("a.welcome-info-action")).toHaveAttribute("href", "/register");
    fireEvent.click(container.querySelector("button.welcome-info-action")!);
    expect(stage).toHaveAttribute("data-view", "selfHost");
  });

  it("should open a conversation from the foot of the page", () => {
    window.scrollTo = vi.fn();
    const { container } = render(page(Page));
    fireEvent.click(within(container.querySelector("footer")!).getByText(en.info.selfHost.title));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(container.querySelector(".welcome-command code")).toHaveTextContent("curl -fsSL https://");
  });

  it("should leave the page's own buttons and the invitation alone", () => {
    story = at(plan, plan.frames.length - 1);
    const { container } = render(page(Page));
    const stage = container.querySelector(".welcome-stage")!;
    for (const own of [".welcome-bar button", ".welcome-bar a", ".invite-card a"]) clickOn(stage, container.querySelector(own)!);
    expect(container.querySelector("dialog")!.open).toBe(false);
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

describe("the back button of the phone", () => {
  beforeEach(() => { story = at(phoneStory, phoneStory.frames.findIndex(({ lines }) => lines.length === 3)); });

  it("should go to the list from the friend, and back to the list from a conversation", () => {
    const { container } = render(page(WelcomeMobilePage));
    const stage = container.querySelector(".welcome-stage")!;
    const phone = () => container.querySelector(".welcome-phone")!;
    clickOn(stage, phone().querySelector("[data-go='list']")!);
    expect(stage).toHaveAttribute("data-view", "list");
    clickOn(stage, phone().querySelector("[data-go='why']")!);
    fireEvent.click(phone().querySelector(".welcome-info-page header button")!);
    expect(stage).toHaveAttribute("data-view", "list");
    clickOn(stage, phone().querySelector("[data-go='story']")!);
    expect(stage).not.toHaveAttribute("data-view");
    expect(phone().querySelector(".welcome-info-page, .phone-home[data-covered='false']")).toBeNull();
  });

  it("should show the friend's message as read after the conversation was open", () => {
    story = at(phoneStory, phoneStory.frames.findIndex(({ phone, lines }) => phone === "conversation" && lines.at(-1)?.id === "arrived") + 1);
    const { container } = render(page(WelcomeMobilePage));
    clickOn(container.querySelector(".welcome-stage")!, container.querySelector(".welcome-phone [data-go='list']")!);
    expect(container.querySelector(".welcome-phone [data-spot='phone-friend'] .ch-tree-badge")).toBeNull();
  });

  it("should leave the list when the page is scrolled, but not a conversation", () => {
    const { container } = render(page(WelcomeMobilePage));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(".welcome-phone [data-go='list']")!);
    fireEvent.scroll(window);
    expect(stage).not.toHaveAttribute("data-view");
    clickOn(stage, container.querySelector(".welcome-phone [data-go='why']")!);
    fireEvent.scroll(window);
    expect(stage).toHaveAttribute("data-view", "why");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(stage).not.toHaveAttribute("data-view");
  });
});

describe("Escape over an open conversation", () => {
  const openFeatures = () => {
    story = at(desktopStory, LIST_AT);
    const { container } = render(page(WelcomePage));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector('.welcome-app [data-go="features"]')!);
    return { container, stage };
  };

  it("should leave the conversation open under the invitation to sign up", () => {
    const { container, stage } = openFeatures();
    clickOn(stage, container.querySelector(".welcome-app .composer-attach, .welcome-app .sidebar-add-action")!);
    expect(container.querySelector("dialog")!.open).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(stage).toHaveAttribute("data-view", "features");
  });

  it("should close the download guide first, then the conversation", () => {
    const browser = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const { container, stage } = openFeatures();
    browser.mockRestore();
    fireEvent.click(container.querySelector(".welcome-app button.welcome-info-action")!);
    expect(screen.getByRole("dialog")).toHaveClass("ss-modal");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stage).toHaveAttribute("data-view", "features");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(stage).not.toHaveAttribute("data-view");
  });
});

describe("the language button", () => {
  const Address = () => <output>{useLocation().pathname}</output>;
  afterEach(async () => { await act(() => i18n.changeLanguage("en")); });

  it.each(["/tr", "/tr/"])("should leave %s when the visitor chooses English there", async (address) => {
    await act(() => i18n.changeLanguage("tr"));
    render(<MemoryRouter initialEntries={[address]}><LanguageButton /><Address /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("status")).toHaveTextContent(/^\/$/);
    expect(i18n.language).toBe("en");
  });

  it("should stay at any other address", () => {
    render(<MemoryRouter initialEntries={["/"]}><LanguageButton /><Address /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("status")).toHaveTextContent(/^\/$/);
    expect(i18n.language).toBe("tr");
  });
});

describe("the name on a computer", () => {
  const scrollTo = vi.spyOn(window, "scrollTo");
  beforeEach(() => { scrollTo.mockReset(); });

  it("should go back to the start from the drawn app's own header", () => {
    story = at(desktopStory, desktopStory.frames.findIndex(({ inVoice }) => inVoice));
    const { container } = render(page(WelcomePage));
    clickOn(container.querySelector(".welcome-stage")!, container.querySelector(".welcome-app .sb-logo")!);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "instant" });
    expect(container.querySelector(".welcome-brand")).toBeDisabled();
  });

  it("should go back to the start from the top bar once the app is gone", () => {
    story = at(desktopStory, desktopStory.frames.length - 1);
    render(page(WelcomePage));
    const name = screen.getByRole("button", { name: en.toStart });
    // The click reaches the stage too, which asks what is there.
    document.elementFromPoint = () => name;
    fireEvent.click(name);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "instant" });
  });
});

describe("the name in the phone's top bar", () => {
  it("should go back to the start of the story from an open conversation", () => {
    story = at(phoneStory, phoneStory.frames.findIndex(({ lines }) => lines.length === 3));
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { container } = render(page(WelcomeMobilePage));
    const stage = container.querySelector(".welcome-stage")!;
    clickOn(stage, container.querySelector(".welcome-phone [data-go='list']")!);
    clickOn(stage, container.querySelector(".welcome-phone [data-go='why']")!);
    fireEvent.click(screen.getByRole("button", { name: en.toStart }));
    expect(stage).not.toHaveAttribute("data-view");
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
    scrollTo.mockRestore();
  });
});
