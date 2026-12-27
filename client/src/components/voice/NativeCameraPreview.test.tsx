import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import NativeCameraPreview from "./NativeCameraPreview";

const h = vi.hoisted(() => ({
  open: vi.fn(), close: vi.fn(async () => {}), sync: vi.fn(async () => {}),
  event: (() => {}) as (event: { kind: "failed" | "previewFailed" }) => void,
}));
vi.mock("../../camera/nativeCameraEffect", () => ({ syncNativeCameraEffect: h.sync }));
vi.mock("../../hooks/useNativeOverlayLayout", () => ({ useNativeOverlayLayout: () => {} }));
vi.mock("../../utils/nativePlugins", () => ({ NativeVoice: {
  openCameraPreview: h.open, closeCameraPreview: h.close,
  addListener: async (_: string, listener: typeof h.event) => { h.event = listener; return { remove: vi.fn() }; },
} }));

beforeEach(() => {
  vi.clearAllMocks();
  h.open.mockResolvedValue(undefined);
  useCameraEffectStore.setState({ effect: "none" });
});

it("should open after the app knows the background and close with the picker", async () => {
  const { unmount } = render(<NativeCameraPreview />);
  await waitFor(() => expect(h.open).toHaveBeenCalledOnce());
  expect(h.sync.mock.invocationCallOrder[0]).toBeLessThan(h.open.mock.invocationCallOrder[0]);
  unmount();
  expect(h.close).toHaveBeenCalled();
});

it("should not open a preview that was closed while the background was sent", async () => {
  let sent!: () => void;
  h.sync.mockReturnValueOnce(new Promise<void>((resolve) => { sent = resolve; }));
  const { unmount } = render(<NativeCameraPreview />);
  unmount();
  await act(async () => sent());
  expect(h.open).not.toHaveBeenCalled();
});

it("should release the camera on a failure and start over on request or on another choice", async () => {
  render(<NativeCameraPreview />);
  await waitFor(() => expect(h.open).toHaveBeenCalledOnce());
  act(() => h.event({ kind: "failed" }));
  expect(h.close).toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(h.open).toHaveBeenCalledTimes(2));
  act(() => h.event({ kind: "failed" }));
  act(() => useCameraEffectStore.getState().setEffect("blur"));
  await waitFor(() => expect(h.open).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("should say that the camera is gone, not that the background failed", async () => {
  render(<NativeCameraPreview />);
  await waitFor(() => expect(h.open).toHaveBeenCalledOnce());
  act(() => h.event({ kind: "previewFailed" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not change the camera state.");
  expect(h.close).toHaveBeenCalled();
});
