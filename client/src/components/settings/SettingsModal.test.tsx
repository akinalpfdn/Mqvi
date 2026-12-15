/** Desktop settings transitions and narrow-window drawer behavior. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, act, cleanup } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const viewport = vi.hoisted(() => ({ narrow: true }));
vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => viewport.narrow, useIsTouch: () => false }));
const navStates = vi.hoisted(() => ({ seen: [] as boolean[] }));
vi.mock("./SettingsNav", () => ({
  default: ({ onNavigate, drawerOpen }: { onNavigate?: () => void; drawerOpen?: boolean }) => {
    navStates.seen.push(drawerOpen ?? false);
    return (
      <button className="settings-nav" data-tour="settings-profile" onClick={onNavigate} aria-label="nav-profile">
        profile
      </button>
    );
  },
}));
vi.mock("./VoiceSettings", () => ({ default: () => null }));
vi.mock("./ProfileSettings", () => ({ default: () => <button data-tour="avatar">avatar</button> }));

import SettingsModal from "./SettingsModal";
import { useSettingsStore } from "../../stores/settingsStore";

describe("SettingsModal in a narrow desktop window", () => {
  beforeEach(() => {
    useSettingsStore.getState().closeSettings();
    navStates.seen = [];
  });

  // The menu used to be opened by an effect, after the first paint: the phone showed Profile full
  // screen for a few frames, then slid the menu in over it.
  it("should open with the menu already out, never drawing the page without it first", () => {
    render(<SettingsModal />);
    act(() => useSettingsStore.getState().openSettings());

    expect(navStates.seen.length).toBeGreaterThan(0);
    expect(navStates.seen.every((open) => open)).toBe(true);
  });

  it("keeps the page inert under the open menu, and usable once an item is chosen", () => {
    const { container, getByLabelText } = render(<SettingsModal />);
    act(() => useSettingsStore.getState().openSettings());
    const avatar = () => container.querySelector('[data-tour="avatar"]');
    expect(avatar()?.closest("[inert]")).not.toBeNull();

    fireEvent.click(getByLabelText("nav-profile"));
    expect(avatar()?.closest("[inert]")).toBeNull();
  });
});

describe("desktop settings spring", () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  const animate = vi.fn((frames: Keyframe[], duration: number) => ({
    frames, currentTime: duration, playbackRate: 1, play: vi.fn(), cancel: vi.fn(),
    onfinish: null as (() => void) | null, oncancel: null as (() => void) | null,
  }));
  const settings = useSettingsStore.getState;

  beforeEach(() => {
    viewport.narrow = false;
    settings().closeSettings();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".ub-settings")) return new DOMRect(200, 712, 34, 34);
      return new DOMRect(this.matches(".settings-nav") ? 12 : 244, 44, 218, 700);
    });
  });
  afterEach(() => {
    cleanup();
    viewport.narrow = true;
    animate.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(Element.prototype, "animate", original);
    else Reflect.deleteProperty(Element.prototype, "animate");
  });

  function mount() {
    return render(<><div className="sidebar"><button className="ub-settings"><svg /></button></div>
      <SettingsModal /></>);
  }

  it("anchors both surfaces at the same gear and reverses in place on Escape", () => {
    const { container } = mount();
    act(() => settings().openSettings());
    const origins = animate.mock.results.map(({ value }) => value.frames[0].transformOrigin).filter(Boolean);
    expect(origins).toEqual(["205px 685px", "-27px 685px"]);
    const lead = animate.mock.results[0].value;
    lead.currentTime = 110;
    fireEvent.keyDown(document, { key: "Escape" });
    expect(lead.playbackRate).toBeLessThan(0);
    expect(lead.currentTime).toBe(110);
    expect(container.querySelector<HTMLElement>(".settings-panel")?.inert).toBe(true);
    act(() => lead.onfinish());
    expect(container.querySelector(".settings-overlay")).toBeNull();
  });

  it("cancels a pending close when a different section is opened directly", () => {
    const { container, getByTitle } = mount();
    act(() => settings().openSettings());
    fireEvent.click(getByTitle("title — ESC"));
    const lead = animate.mock.results[0].value;
    expect(lead.play).toHaveBeenCalledOnce();
    act(() => settings().openSettings("voice"));
    expect(lead.onfinish).toBeNull();
    expect(lead.cancel).toHaveBeenCalled();
    expect(container.querySelector<HTMLElement>(".settings-panel")?.inert).toBe(false);
    fireEvent.click(container.querySelector(".settings-overlay")!);
    expect(settings().isOpen).toBe(false);
  });

  it("skips both transitions with reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { getByTitle } = mount();
    act(() => settings().openSettings());
    fireEvent.click(getByTitle("title — ESC"));
    expect(settings().isOpen).toBe(false);
    expect(animate).not.toHaveBeenCalled();
  });
});
