import { fireEvent, render } from "@testing-library/react";
import { RemoteParticipant, RemoteTrackPublication, Track } from "livekit-client";
import { expect, it, vi } from "vitest";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import CameraVideo from "./CameraVideo";
import "../../i18n";

it("releases the remote LiveKit subscription on hide, not when switching focus", () => {
  // Real SDK publication and managed VideoTrack, without a signal connection or media.
  const participant = new RemoteParticipant({} as ConstructorParameters<typeof RemoteParticipant>[0], "PA_1", "peer");
  const publication = new RemoteTrackPublication(Track.Kind.Video, {
    sid: "TR_1", name: "camera", source: Track.sourceToProto(Track.Source.Camera),
  } as ConstructorParameters<typeof RemoteTrackPublication>[1], true);
  const setSubscribed = vi.spyOn(publication, "setSubscribed");
  const camera = { participant, publication, source: Track.Source.Camera };
  const video = (focused: boolean) => (
    <CameraVideo camera={camera} local={false} focused={focused} onFocusCamera={vi.fn()} />
  );
  const { container, rerender, unmount } = render(video(false));
  expect(container.querySelector("select")).toBeNull();
  const element = container.querySelector("video");
  if (!element) throw new Error("LiveKit did not mount the camera");
  const rotate = (width: number, height: number) => {
    Object.defineProperties(element, {
      videoWidth: { configurable: true, value: width },
      videoHeight: { configurable: true, value: height },
    });
    fireEvent(element, new Event("resize"));
    expect(container.querySelector("button")?.style.getPropertyValue("--camera-ratio")).toBe(String(width / height));
  };
  rotate(720, 1280);
  rerender(video(true));
  rotate(1280, 720);
  expect(container.querySelector("video")).toBe(element);
  expect(setSubscribed).not.toHaveBeenCalledWith(false);
  unmount();
  expect(setSubscribed).toHaveBeenCalledWith(false);
});

it("switches the local camera without triggering the tile focus action", () => {
  const participant = new RemoteParticipant({} as ConstructorParameters<typeof RemoteParticipant>[0], "PA_2", "self");
  const publication = new RemoteTrackPublication(Track.Kind.Video, {
    sid: "TR_2", name: "camera", source: Track.sourceToProto(Track.Source.Camera),
  } as ConstructorParameters<typeof RemoteTrackPublication>[1], true);
  const select = vi.fn();
  const focus = vi.fn();
  const devices = [{ deviceId: "usb", label: "Desk camera" } as MediaDeviceInfo];
  useRoomCameraStore.setState({ controls: { on: true, busy: false, deviceId: "", devices, toggle: vi.fn(), select } });
  const { getByRole, unmount } = render(
    <CameraVideo camera={{ participant, publication, source: Track.Source.Camera }} local focused={false} onFocusCamera={focus} />
  );
  try {
    const picker = getByRole("combobox");
    fireEvent.click(picker);
    fireEvent.change(picker, { target: { value: "usb" } });
    expect(select).toHaveBeenCalledWith("usb");
    expect(focus).not.toHaveBeenCalled();
  } finally {
    unmount();
    useRoomCameraStore.setState({ controls: null });
  }
});
