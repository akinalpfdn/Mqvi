import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CameraEffectError } from "../../camera/effectSession";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { useRoomCameraStore, type RoomCameraControls } from "../../stores/roomCameraStore";
import CameraEffectPicker from "./CameraEffectPicker";
import CameraEffectPreview from "./CameraEffectPreview";
import CameraControl from "./controls/CameraControl";

const { feed, state, reportMedia } = vi.hoisted(() => ({
  reportMedia: vi.fn(),
  feed: { open: vi.fn(), stop: vi.fn(), track: { attach: vi.fn(), detach: vi.fn() } },
  state: { blocker: null as "gpu" | null, cameraTrack: undefined as unknown },
}));
vi.mock("../../errorReporting", () => ({ reportMedia }));
vi.mock("../../camera/cameraFeed", () => ({ CameraFeed: { open: feed.open } }));
vi.mock("../../camera/effectSupport", () => ({ cameraEffectBlocker: () => state.blocker }));
vi.mock("@livekit/components-react", () => ({
  useLocalParticipant: () => ({ localParticipant: { identity: "me" }, cameraTrack: state.cameraTrack }),
  VideoTrack: () => <div data-testid="published" />,
}));

const controls = (overrides: Partial<RoomCameraControls> = {}): RoomCameraControls => ({
  on: false, busy: false, deviceId: "cam", devices: [], toggle: vi.fn(), select: vi.fn(), ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.blocker = null;
  state.cameraTrack = undefined;
  feed.open.mockResolvedValue(feed);
  useCameraEffectStore.setState({ effect: "none", isPickerOpen: false });
  useRoomCameraStore.setState({ controls: controls(), denied: false });
});

it("should preview the selected camera without publishing and release it on close", async () => {
  const { unmount } = render(<CameraEffectPicker preview={<CameraEffectPreview />} />);
  await waitFor(() => expect(feed.track.attach).toHaveBeenCalledOnce());
  expect(feed.open).toHaveBeenCalledWith(expect.objectContaining({ deviceId: "cam" }));
  unmount();
  expect(feed.stop).toHaveBeenCalledOnce();
});

it("should show the published picture instead of a second capture while the camera is on", () => {
  state.cameraTrack = { track: {} };
  useRoomCameraStore.setState({ controls: controls({ on: true }) });
  render(<CameraEffectPicker preview={<CameraEffectPreview />} />);
  expect(screen.getByTestId("published")).toBeInTheDocument();
  expect(feed.open).not.toHaveBeenCalled();
});

it("should save the picked effect", async () => {
  render(<CameraEffectPicker preview={<CameraEffectPreview />} />);
  await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Library" })); });
  expect(useCameraEffectStore.getState().effect).toBe("library");
  expect(screen.getByRole("radio", { name: "Library" })).toBeChecked();
});

it("should disable the effects and say why on a device below the minimum", async () => {
  state.blocker = "gpu";
  render(<CameraEffectPicker preview={<CameraEffectPreview />} />);
  await act(async () => {});
  expect(screen.getByRole("radio", { name: "Blur" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "None" })).toBeEnabled();
  expect(screen.getByText(/need a graphics card/)).toBeInTheDocument();
});

it("should explain a failed preview and start over on request or on another choice", async () => {
  feed.open.mockRejectedValue(new CameraEffectError("failed"));
  render(<CameraEffectPicker preview={<CameraEffectPreview />} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("your camera stays off");
  expect(reportMedia).toHaveBeenCalledWith("video.effect.failed", { scope: undefined });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(feed.open).toHaveBeenCalledTimes(2));
  await screen.findByRole("alert");
  feed.open.mockResolvedValue(feed);
  fireEvent.click(screen.getByRole("radio", { name: "Blur" }));
  await waitFor(() => expect(feed.track.attach).toHaveBeenCalledOnce());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("should open from the camera menu and from the camera list without changing the device", () => {
  const camera = controls();
  useRoomCameraStore.setState({ controls: camera });
  const { unmount } = render(<CameraControl variant="room" options="context" />);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Toggle Camera" }));
  fireEvent.click(screen.getByRole("button", { name: "Camera background…" }));
  expect(useCameraEffectStore.getState().isPickerOpen).toBe(true);
  unmount();
  useCameraEffectStore.setState({ isPickerOpen: false });
  render(<CameraControl variant="userBar" options="arrow" />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "mqvi:background" } });
  expect(useCameraEffectStore.getState().isPickerOpen).toBe(true);
  expect(camera.select).not.toHaveBeenCalled();
});
