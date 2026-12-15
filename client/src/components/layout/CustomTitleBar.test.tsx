import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../i18n";
import type { DesktopUpdate } from "../../types/desktopUpdate";
import CustomTitleBar from "./CustomTitleBar";

vi.mock("../shared/InfoModal", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["darwin", "win32", "linux"])("keeps a single set of window controls on %s", (platform) => {
  const api = {
    platform,
    onUpdateState: vi.fn<(listener: (state: DesktopUpdate) => void) => void>(),
    onMaximizedChange: vi.fn(),
    removeMaximizedListener: vi.fn(),
    minimizeWindow: vi.fn(),
    maximizeWindow: vi.fn(),
    closeWindow: vi.fn(),
    installUpdate: vi.fn(),
  };
  vi.stubGlobal("electronAPI", api);
  const { container } = render(<CustomTitleBar />);
  expect(container.querySelector(".titlebar-icon-btn")).toBeInTheDocument();
  const notify = api.onUpdateState.mock.calls[0][0];
  act(() => notify({ status: "downloading", required: false, version: "4.0.0", progress: 23 }));
  expect(container.querySelector(".update-notification")).toHaveTextContent("23%");
  expect(container.querySelector("dialog")).toBeNull();
  act(() => notify({ status: "ready", required: false, version: "4.0.0", progress: 100 }));
  fireEvent.click(container.querySelector(".update-notification button:last-child")!);
  expect(container.querySelector(".update-notification")).toBeNull();
  expect(api.installUpdate).not.toHaveBeenCalled();
  fireEvent.click(container.querySelector(".titlebar-update-btn")!);
  expect(api.installUpdate).toHaveBeenCalledOnce();

  const controls = container.querySelectorAll(".titlebar-btn");
  if (platform === "darwin") {
    expect(controls).toHaveLength(0);
    expect(api.onMaximizedChange).not.toHaveBeenCalled();
  } else {
    expect(controls).toHaveLength(3);
    controls.forEach((button) => fireEvent.click(button));
    expect(api.minimizeWindow).toHaveBeenCalledOnce();
    expect(api.maximizeWindow).toHaveBeenCalledOnce();
    expect(api.closeWindow).toHaveBeenCalledOnce();
  }
});

it("keeps startup updates modal, retries failures and cancels stale install timers on unmount", () => {
  vi.useFakeTimers();
  // jsdom has no dialog top layer. Exercise React's lifecycle with the platform calls stubbed.
  const proto = HTMLDialogElement.prototype;
  const show = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  const hide = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
  const unsubscribe = vi.fn();
  const api = {
    platform: "darwin",
    onUpdateState: vi.fn<(listener: (state: DesktopUpdate) => void) => () => void>().mockReturnValue(unsubscribe),
    retryUpdate: vi.fn(),
    installUpdate: vi.fn(),
    relaunch: vi.fn(),
  };
  vi.stubGlobal("electronAPI", api);
  const update = { required: true, version: "4.0.0", progress: 52 };
  const ready = { ...update, status: "ready", progress: 100 } as const;
  const methods = Object.getOwnPropertyDescriptors(proto);
  Object.assign(proto, { showModal: show, close: hide });
  try {
    const first = render(<CustomTitleBar />);
    const notify = api.onUpdateState.mock.calls[0][0];
    expect(first.container.querySelector("dialog")).toBeNull();
    act(() => notify({ ...update, status: "downloading" }));
    expect(first.getByRole("progressbar")).toHaveAttribute("value", "52");
    expect(first.container.querySelector(".update-notification")).toBeNull();
    expect(fireEvent(first.getByRole("dialog"), new Event("cancel", { cancelable: true }))).toBe(false);
    act(() => notify({ ...update, status: "downloadFailed" }));
    fireEvent.click(first.getByRole("dialog").querySelector("button")!);
    expect(api.retryUpdate).toHaveBeenCalledOnce();
    act(() => notify(ready));
    expect(show).toHaveBeenCalledOnce();
    first.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(hide).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(1200));
    expect(api.installUpdate).not.toHaveBeenCalled();
    const second = render(<CustomTitleBar />);
    const replay = api.onUpdateState.mock.calls[1][0];
    act(() => replay(ready));
    act(() => vi.advanceTimersByTime(1200));
    expect(api.installUpdate).toHaveBeenCalledOnce();
    act(() => replay({ ...update, status: "installFailed" }));
    fireEvent.click(second.getByRole("dialog").querySelector("button")!);
    expect(api.relaunch).toHaveBeenCalledOnce();
  } finally {
    cleanup();
    Reflect.deleteProperty(proto, "showModal");
    Reflect.deleteProperty(proto, "close");
    Object.defineProperties(proto, methods);
    vi.useRealTimers();
  }
});
