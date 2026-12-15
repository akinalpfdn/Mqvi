import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../i18n";
import CustomTitleBar from "./CustomTitleBar";

vi.mock("../shared/InfoModal", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["darwin", "win32", "linux"])("keeps a single set of window controls on %s", (platform) => {
  const api = {
    platform,
    onUpdateDownloaded: vi.fn<(ready: () => void) => void>(),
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
  act(() => api.onUpdateDownloaded.mock.calls[0][0]());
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
