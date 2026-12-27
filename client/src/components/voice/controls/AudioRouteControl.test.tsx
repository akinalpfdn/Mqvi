/**
 * The phone's output wheel. What it shows must be what is heard, and only a deliberate stop on another
 * device may move the sound there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "../../../i18n";
import AudioRouteControl from "./AudioRouteControl";
import { WHEEL_SLOT } from "../../../hooks/useWheel";
import { useNativeAudioRouteStore } from "../../../stores/nativeAudioRouteStore";
import { useVoiceStore } from "../../../stores/voiceStore";
import { useToastStore } from "../../../stores/toastStore";
import { handleBack } from "../../../utils/backStack";
import type { NativeAudioRoute } from "../../../utils/nativePlugins";

const device = (id: string, kind: NativeAudioRoute["devices"][number]["kind"], name?: string, selectable = true) =>
  ({ id, kind, name, selectable });
const AUTO = device("automatic", "automatic");
const EAR = device("e", "earpiece");
const SPEAKER = device("s", "speaker");
const BUDS = device("b", "bluetooth", "Buds");

const base: NativeAudioRoute = {
  generation: 1, revision: 1, status: "active", currentId: "s", pendingId: null,
  preferred: { kind: "speaker", id: "s" }, devices: [AUTO, EAR, SPEAKER],
};
const select = vi.fn();
const refresh = vi.fn(async () => {});
const toggleDeafen = vi.fn();
let clock = 0;

function show(route: Partial<NativeAudioRoute> | null, error: "read" | "select" | null = null) {
  act(() => useNativeAudioRouteStore.setState({ route: route && { ...base, ...route }, error }));
}
function start(route: Partial<NativeAudioRoute> | null = {}, error: "read" | "select" | null = null) {
  useNativeAudioRouteStore.setState({ route: route && { ...base, ...route }, error, select, refresh });
  render(<AudioRouteControl onToggleDeafen={toggleDeafen} locked={false} />);
}
const bar = () => screen.getByRole("button", { name: /Audio device/ });
const wheel = () => screen.queryByRole("radiogroup", { name: "Audio device" });
const middleName = () => document.querySelector(".route-name")?.textContent;
/** What the button shows: every device's place, in slots below the middle. */
const shown = () => [...bar().querySelectorAll<HTMLElement>(".route-item")]
  .map((item) => `${item.dataset.device}:${Math.round(Number(item.style.getPropertyValue("--at")))}`);

function pointer(target: Element | Window, type: string, y: number, after = 100) {
  clock += after;
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  Object.defineProperties(event, {
    pointerId: { value: 1 }, isPrimary: { value: true }, timeStamp: { value: clock },
  });
  act(() => { fireEvent(target, event); });
}
/** Up by this many options, slowly enough not to be a flick. */
function pull(slots: number, on: Element = bar()) {
  const direction = Math.sign(slots) || 1;
  pointer(on, "pointerdown", 500);
  pointer(window, "pointermove", 500 - direction * 10);
  pointer(window, "pointermove", 500 - direction * 10 - slots * WHEEL_SLOT);
}
function letGo() {
  pointer(window, "pointerup", 0);
  fireEvent.click(bar()); // the browser's click after any press
}
/** A finger resting on the button opens the wheel. */
function hold() {
  pointer(bar(), "pointerdown", 500);
  wait(500);
  letGo();
}
/** In steps: a timer set by an effect starts only once React has run it. */
function wait(ms: number) {
  for (let left = ms; left > 0; left -= 100) act(() => { vi.advanceTimersByTime(Math.min(left, 100)); });
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000;
  select.mockReset();
  toggleDeafen.mockReset();
  useVoiceStore.setState({ isDeafened: false });
  refresh.mockClear();
  useToastStore.setState({ toasts: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useNativeAudioRouteStore.setState(useNativeAudioRouteStore.getInitialState());
});

describe("choosing with the wheel", () => {
  it("should open under the finger, switch only at rest, and close by itself", () => {
    start();
    expect(wheel()).toBeNull();

    pull(1); // speaker -> round to automatic
    expect(middleName()).toBe("Automatic");
    pointer(window, "pointermove", 490 - 2 * WHEEL_SLOT); // on to the earpiece
    expect(middleName()).toBe("Earpiece");
    expect(select).not.toHaveBeenCalled();

    letGo();
    wait(600);
    expect(select).toHaveBeenCalledExactlyOnceWith("e", 1);
    expect(wheel()).not.toBeNull();

    show({ revision: 2, pendingId: "e" });
    wait(3_000);
    expect(screen.getByRole("status")).toHaveTextContent("Switching device…");
    show({ revision: 3, currentId: "e", preferred: { kind: "earpiece", id: "e" } });
    wait(1_000);
    expect(wheel()).toBeNull();
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Earpiece");
  });

  it("should choose nothing when brought back to where it began", () => {
    start();
    pull(1);
    pointer(window, "pointermove", 490);
    letGo();
    wait(2_000);

    expect(select).not.toHaveBeenCalled();
    expect(wheel()).toBeNull();
  });

  it("should carry on with a flick", () => {
    start();
    pointer(bar(), "pointerdown", 500);
    pointer(window, "pointermove", 490, 10);
    pointer(window, "pointermove", 490 - WHEEL_SLOT * 0.4, 40);
    pointer(window, "pointerup", 490 - WHEEL_SLOT * 0.4, 5);
    wait(600);

    expect(select).toHaveBeenCalledWith("automatic", 1);
  });

  it("should open while held without choosing, then choose with a tap and close", () => {
    start();
    hold();
    wait(5_000);
    expect(wheel()).not.toBeNull();
    expect(screen.getByRole("radio", { name: "Speaker" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Earpiece" }));
    expect(select).toHaveBeenCalledExactlyOnceWith("e", 1);
    expect(wheel()).toBeNull();
  });

  it.each([
    ["a press elsewhere", () => pointer(document.body, "pointerdown", 0)],
    ["Android's back", () => { handleBack(); }],
  ])("should close with %s and choose nothing", (_, leave) => {
    start();
    hold();
    act(() => { leave(); });
    expect(wheel()).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it("should take a slightly shaky tap for a tap", () => {
    start();
    pointer(bar(), "pointerdown", 500);
    pointer(window, "pointermove", 503);
    expect(wheel()).toBeNull();
    letGo();
    expect(toggleDeafen).toHaveBeenCalledOnce();
  });

  it("should choose nothing when the system takes the finger away", () => {
    start();
    pull(-1);
    expect(middleName()).toBe("Earpiece");
    pointer(window, "pointercancel", 0);
    wait(600);
    expect(select).not.toHaveBeenCalled();
    expect(middleName()).toBe("Speaker");
  });

  it("should end instead of looping with two options", () => {
    start({ devices: [AUTO, SPEAKER] });
    pull(2);
    letGo();
    wait(600);
    expect(select).not.toHaveBeenCalled(); // speaker is the last one
    pull(-1);
    letGo();
    wait(600);
    expect(select).toHaveBeenCalledWith("automatic", 1);
  });

  it("should stop at once when motion is reduced", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") }));
    start();
    pull(-1);
    pointer(window, "pointerup", 0);
    expect(select).toHaveBeenCalledWith("e", 1);
  });
});

describe("what the wheel shows", () => {
  it("should show the playing device between the one before and the one after", () => {
    start({ devices: [AUTO, EAR, SPEAKER, BUDS] });
    expect(shown()).toEqual(["earpiece:-1", "speaker:0", "bluetooth:1"]);
  });

  // Automatic is a choice, not an output: still, the button is about what is heard.
  it.each([["chosen", { kind: "automatic", id: "automatic" }], ["not chosen", base.preferred]] as const)(
    "should show Automatic only while the wheel turns, %s", (_, preferred) => {
      start({ preferred });
      expect(shown()).toEqual(["earpiece:-1", "speaker:0", "earpiece:1"]);

      pull(1);
      expect(shown().map((item) => item.split(":")[0])).toContain("automatic");
      pointer(window, "pointermove", 490);
      letGo();
      wait(600);
      expect(shown()).toEqual(["earpiece:-1", "speaker:0", "earpiece:1"]);
    });

  it("should have no neighbours when only one output plays", () => {
    start({ devices: [AUTO, SPEAKER] });
    expect(shown()).toEqual(["speaker:0"]);
  });

  it("should show the device being switched to, with the others around it", () => {
    start({ pendingId: "e" });
    expect(shown()).toEqual(["earpiece:0", "speaker:1", "speaker:-1"]);
  });

  it("should show an output only the system can choose while it plays", () => {
    start({ devices: [AUTO, EAR, SPEAKER, device("x", "other", undefined, false)], currentId: "x" });
    expect(shown()).toContain("other:0");
    cleanup();
    start({ devices: [AUTO, EAR, SPEAKER, device("x", "other", undefined, false)] });
    expect(shown().join()).not.toContain("other");
  });

  it("should tell what Automatic is playing through", () => {
    start({ preferred: { kind: "automatic", id: "automatic" } });
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Automatic, Speaker in use");

    hold();
    expect(middleName()).toBe("Automatic");
    expect(screen.getByText("In use · Speaker")).toBeInTheDocument();
  });

  it("should say the saved device is missing, and keep it saved when the wheel comes back", () => {
    start({ preferred: { kind: "bluetooth", id: null } });
    hold();
    expect(screen.getByText(/Saved device unavailable/)).toBeInTheDocument();
    pointer(document.body, "pointerdown", 0);

    pull(1);
    pointer(window, "pointermove", 490);
    letGo();
    wait(600);
    expect(select).not.toHaveBeenCalled();
  });

  it("should turn to an output that changed elsewhere, without choosing it", () => {
    start();
    show({ revision: 2, devices: [AUTO, EAR, SPEAKER, BUDS], currentId: "b", preferred: { kind: "bluetooth", id: "b" } });
    wait(600);
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Buds");
    expect(select).not.toHaveBeenCalled();
    expect(wheel()).toBeNull();
  });

  // The phone can move the sound on its own while the choice stays: what is heard is what is shown,
  // and turning to it must not make it the choice.
  it("should show the device playing, not the one that was chosen", () => {
    start();
    show({ revision: 2, currentId: "e" });
    wait(600);
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Earpiece");
    expect(select).not.toHaveBeenCalled();
  });

  it("should stay on the same device when another one appears before it", () => {
    start();
    pull(-1);
    expect(middleName()).toBe("Earpiece");
    show({ revision: 2, devices: [AUTO, BUDS, EAR, SPEAKER] });
    expect(middleName()).toBe("Earpiece");
    letGo();
    wait(600);
    expect(select).toHaveBeenCalledExactlyOnceWith("e", 1);
  });

  it("should choose nothing when the device in the middle leaves", () => {
    start({ devices: [AUTO, SPEAKER, BUDS] });
    pull(1);
    expect(middleName()).toBe("Buds");
    show({ revision: 2, devices: [AUTO, SPEAKER] });
    letGo();
    wait(600);
    expect(select).not.toHaveBeenCalled();
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Speaker");
  });

  it("should close and drop the choice when the room changes", () => {
    start();
    pull(-1);
    show({ generation: 2, revision: 1 });
    expect(wheel()).toBeNull();
    letGo();
    wait(600);
    expect(select).not.toHaveBeenCalled();
  });
});

describe("when switching fails", () => {
  it("should say so in the open wheel", () => {
    start();
    pull(-1);
    letGo();
    wait(600);
    show({ revision: 2 }, "select");
    wait(3_000);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't switch devices");
    expect(bar()).toHaveAccessibleName("Deafen. Audio device: Speaker");
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("should say so in a toast once the wheel is closed, but only for its own choice", () => {
    start();
    show({}, "select");
    expect(useToastStore.getState().toasts).toHaveLength(0);
    show({});
    hold();
    fireEvent.click(screen.getByRole("radio", { name: "Earpiece" }));
    show({ revision: 2, pendingId: "e" });
    expect(useToastStore.getState().toasts).toHaveLength(0);
    show({ revision: 3 }, "select");
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });
});

describe("as the deafen button", () => {
  it("should deafen with a tap, and never with a pull or a hold", () => {
    start();
    pointer(bar(), "pointerdown", 500);
    letGo();
    expect(toggleDeafen).toHaveBeenCalledOnce();
    expect(wheel()).toBeNull();

    pull(1);
    letGo();
    wait(600);
    expect(toggleDeafen).toHaveBeenCalledOnce();

    pointer(document.body, "pointerdown", 0);
    hold();
    expect(wheel()).not.toBeNull();
    expect(toggleDeafen).toHaveBeenCalledOnce();
  });

  it("should close the open wheel with a tap instead of deafening", () => {
    start();
    hold();
    pointer(bar(), "pointerdown", 500);
    letGo();
    expect(wheel()).toBeNull();
    expect(toggleDeafen).not.toHaveBeenCalled();
  });

  it("should cross out the device while deafened, and still switch it", () => {
    start();
    act(() => useVoiceStore.setState({ isDeafened: true }));
    expect(bar()).toHaveAttribute("aria-pressed", "true");
    expect(bar()).toHaveAccessibleName("Undeafen. Audio device: Speaker");
    expect([...bar().querySelectorAll(".route-icon")].filter((icon) => icon.getAttribute("data-off") === "true")).toHaveLength(1);
    pull(-1);
    letGo();
    wait(600);
    expect(select).toHaveBeenCalledWith("e", 1);
  });

  it.each<[string, Partial<NativeAudioRoute> | null]>([
    ["there is no audio yet", { status: "waiting", devices: [], currentId: null }], ["the outputs could not be read", null],
  ])(
    "should stay a plain deafen button when %s", (_, route) => {
      start(route, route ? null : "read");
      fireEvent.click(screen.getByRole("button", { name: "Deafen" }));
      expect(toggleDeafen).toHaveBeenCalledOnce();
    });

  it("should be locked by a server deafen", () => {
    start();
    cleanup();
    render(<AudioRouteControl onToggleDeafen={toggleDeafen} locked />);
    expect(screen.getByRole("button", { name: /^Server Deafened/ })).toBeDisabled();
  });
});
