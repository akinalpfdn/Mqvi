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
let clock = 0;

function show(route: Partial<NativeAudioRoute> | null, error: "read" | "select" | null = null) {
  act(() => useNativeAudioRouteStore.setState({ route: route && { ...base, ...route }, error }));
}
function start(route: Partial<NativeAudioRoute> | null = {}, error: "read" | "select" | null = null) {
  useNativeAudioRouteStore.setState({ route: route && { ...base, ...route }, error, select, refresh });
  render(<AudioRouteControl />);
}
const bar = () => screen.getByRole("button", { name: /^Audio device/ });
const wheel = () => screen.queryByRole("radiogroup", { name: "Audio device" });
const middleName = () => document.querySelector(".route-name")?.textContent;
const icons = () => bar().querySelectorAll(".route-item");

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
/** In steps: a timer set by an effect starts only once React has run it. */
function wait(ms: number) {
  for (let left = ms; left > 0; left -= 100) act(() => { vi.advanceTimersByTime(Math.min(left, 100)); });
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000;
  select.mockReset();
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
    expect(bar()).toHaveAccessibleName("Audio device: Earpiece");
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

  it("should open on a tap without choosing, then choose with a tap and close", () => {
    start();
    fireEvent.click(bar());
    wait(5_000);
    expect(wheel()).not.toBeNull();
    expect(screen.getByRole("radio", { name: "Speaker" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Earpiece" }));
    expect(select).toHaveBeenCalledExactlyOnceWith("e", 1);
    expect(wheel()).toBeNull();
  });

  it.each([
    ["the button", () => fireEvent.click(bar())],
    ["a press elsewhere", () => pointer(document.body, "pointerdown", 0)],
    ["Android's back", () => { handleBack(); }],
  ])("should close with %s and choose nothing", (_, leave) => {
    start();
    fireEvent.click(bar());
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
    expect(wheel()).not.toBeNull();
    expect(middleName()).toBe("Speaker");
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
    expect(icons()).toHaveLength(2);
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
  it("should tell what Automatic is playing through", () => {
    start({ preferred: { kind: "automatic", id: "automatic" } });
    expect(bar()).toHaveAccessibleName("Audio device: Automatic, Speaker in use");
    expect(bar().querySelector(".route-auto")).not.toBeNull();

    fireEvent.click(bar());
    expect(middleName()).toBe("Automatic");
    expect(screen.getByText("In use · Speaker")).toBeInTheDocument();
  });

  it("should say the saved device is missing, and keep it saved when the wheel comes back", () => {
    start({ preferred: { kind: "bluetooth", id: null } });
    fireEvent.click(bar());
    expect(screen.getByText(/Saved device unavailable/)).toBeInTheDocument();
    fireEvent.click(bar());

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
    expect(bar()).toHaveAccessibleName("Audio device: Buds");
    expect(select).not.toHaveBeenCalled();
    expect(wheel()).toBeNull();
  });

  // The phone can move the sound on its own while the choice stays: what is heard is what is shown,
  // and turning to it must not make it the choice.
  it("should show the device playing, not the one that was chosen", () => {
    start();
    show({ revision: 2, currentId: "e" });
    wait(600);
    expect(bar()).toHaveAccessibleName("Audio device: Earpiece");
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
    expect(bar()).toHaveAccessibleName("Audio device: Speaker");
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
    expect(bar()).toHaveAccessibleName("Audio device: Speaker");
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("should say so in a toast once the wheel is closed, but only for its own choice", () => {
    start();
    show({}, "select");
    expect(useToastStore.getState().toasts).toHaveLength(0);
    show({});
    fireEvent.click(bar());
    fireEvent.click(screen.getByRole("radio", { name: "Earpiece" }));
    show({ revision: 2, pendingId: "e" });
    expect(useToastStore.getState().toasts).toHaveLength(0);
    show({ revision: 3 }, "select");
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });
});

describe("without outputs", () => {
  it("should say it waits for audio", () => {
    start({ status: "waiting", devices: [], currentId: null });
    fireEvent.click(bar());
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for audio…");
  });

  it("should read again on a tap when reading failed", () => {
    start(null, "read");
    fireEvent.click(bar());
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't load devices");
  });
});
