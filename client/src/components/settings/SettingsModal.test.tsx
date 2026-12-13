/** In a narrow desktop window the settings menu is a drawer over the page; while it is open the page is not usable. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => true, useIsTouch: () => false }));
const navStates = vi.hoisted(() => ({ seen: [] as boolean[] }));
vi.mock("./SettingsNav", () => ({
  default: ({ onNavigate, drawerOpen }: { onNavigate?: () => void; drawerOpen?: boolean }) => {
    navStates.seen.push(drawerOpen ?? false);
    return (
      <button data-tour="settings-profile" onClick={onNavigate} aria-label="nav-profile">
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
