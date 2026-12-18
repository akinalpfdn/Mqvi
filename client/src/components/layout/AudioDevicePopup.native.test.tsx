import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "../../i18n";
import AudioDevicePopup from "./AudioDevicePopup";
import MoreControl from "../voice/controls/MoreControl";
import { useAudioDeviceStore } from "../../stores/audioDeviceStore";
import { startNativeAudioRoutes, useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import type { NativeAudioRoute } from "../../utils/nativePlugins";
import { handleBack } from "../../utils/backStack";
import { coverings } from "../../hooks/useNativeOverlayLayout";
import styles from "../../styles/globals.css?raw";

const native = vi.hoisted(() => ({ voice: false, select: vi.fn(), read: vi.fn() }));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  usesNativeVoice: () => native.voice,
  NativeVoice: {
    selectAudioRoute: native.select, getAudioRouteState: native.read,
    addListener: async () => ({ remove: vi.fn() }),
  },
}));
vi.mock("@capacitor/app", () => ({ App: { addListener: async () => ({ remove: vi.fn() }) } }));

const active: NativeAudioRoute = {
  generation: 4, revision: 7, status: "active", currentId: "s", pendingId: null,
  preferred: { kind: "automatic", id: "automatic" },
  devices: [
    { id: "automatic", kind: "automatic", selectable: true },
    { id: "s", kind: "speaker", selectable: true },
    { id: "b", kind: "bluetooth", name: "Buds", selectable: true },
    { id: "x", kind: "other", selectable: false },
  ],
};
let dispose: (() => void) | undefined;

function open(kind: "input" | "output") {
  render(<AudioDevicePopup kind={kind} anchorEl={document.createElement("button")} onClose={() => {}} />);
}

beforeEach(() => {
  native.voice = false;
  native.read.mockResolvedValue(active);
  native.select.mockReset();
  useAudioDeviceStore.setState({
    devices: [{ kind: "audioinput", deviceId: "mic-1", label: "USB Mic" }],
    ensureListed: vi.fn(async () => {}),
  });
});
afterEach(() => {
  cleanup();
  dispose?.();
  dispose = undefined;
  useNativeAudioRouteStore.setState(useNativeAudioRouteStore.getInitialState());
});

describe("AudioDevicePopup in the mobile apps", () => {
  it.each(["input", "output"] as const)("switches the native route from %s without listing browser mics", async (kind) => {
    native.voice = true;
    dispose = startNativeAudioRoutes();
    native.select.mockResolvedValue({ ...active, revision: 9, preferred: { kind: "bluetooth", id: "b" }, currentId: "b" });
    open(kind);
    expect(screen.queryByText("Input Device")).toBeNull();
    expect(useAudioDeviceStore.getState().ensureListed).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText("In use · Speaker"));
    expect(screen.getByRole("button", { name: "Automatic", pressed: true })).toBeEnabled();
    expect(screen.getByRole("button", { name: "System output" })).toBeDisabled();
    fireEvent.click(screen.getByText("Buds"));
    expect(native.select).toHaveBeenCalledExactlyOnceWith({ id: "b", generation: 4, revision: 7 });
    expect(await screen.findByText("In use · Buds")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Buds", pressed: true })).toBeEnabled();
  });

  it("cuts the tablet's side list out of native video even outside the popup rectangle", () => {
    native.voice = true;
    useNativeAudioRouteStore.setState({ route: active });
    render(<style>{styles.slice(styles.indexOf(".adp-popup {"), styles.indexOf(".adp-range {"))}</style>);
    open("output");
    fireEvent.click(screen.getByText("In use · Speaker"));
    const list = screen.getByRole("group", { name: "Audio device" });
    expect(list).toHaveClass("right");
    const hit = screen.getByText("Buds");
    const rect = { x: 268, y: 320, width: 280, height: 160 };
    list.getBoundingClientRect = () => new DOMRect(rect.x, rect.y, rect.width, rect.height);
    const original = document.elementFromPoint;
    document.elementFromPoint = () => hit;
    try {
      expect(coverings([rect], rect, [document.createElement("video")])).toEqual([rect]);
    } finally {
      document.elementFromPoint = original;
    }
  });

  it("keeps mic sliders and separates fallback, pending selection and actual output", () => {
    native.voice = true;
    useNativeAudioRouteStore.setState({ route: {
      ...active, preferred: { kind: "wired", id: null }, pendingId: "b",
    } });
    open("input");
    expect(screen.getByText("Mic Sensitivity")).toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(2);
    fireEvent.click(screen.getByText("In use · Speaker"));
    expect(screen.getByText(/Saved device unavailable/)).toBeInTheDocument();
    expect(screen.getByText("Switching device…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Buds", pressed: false })).toBeInTheDocument();
  });

  it.each([true, false])("shows routes directly on the phone and goes back to the menu (DM %s)", (nativeCall) => {
    native.voice = true;
    useNativeAudioRouteStore.setState({ route: active });
    render(<MoreControl variant="room" nativeCall={nativeCall} />);
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(!!screen.queryByText("Microphone options")).toBe(!nativeCall);
    fireEvent.click(screen.getByRole("button", { name: "Audio device" }));
    expect(screen.getByRole("group", { name: "Audio device" })).toHaveClass("inline");
    expect(screen.getByText("Buds")).toBeInTheDocument();
    act(() => { handleBack(); });
    expect(screen.getByRole("button", { name: "Audio device" })).toBeInTheDocument();
    expect(screen.queryByText("Buds")).toBeNull();
  });

  it("still lists devices on the web and the desktop app", () => {
    open("input");
    expect(screen.getByText("Input Device")).toBeInTheDocument();
    expect(screen.queryByText("Audio device")).toBeNull();
    expect(useAudioDeviceStore.getState().ensureListed).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText("Input Device"));
    expect(screen.getByRole("button", { name: "USB Mic" })).toBeEnabled();
  });
});
