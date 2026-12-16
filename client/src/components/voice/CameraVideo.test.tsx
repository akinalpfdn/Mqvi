import { fireEvent, render } from "@testing-library/react";
import { RemoteParticipant, RemoteTrackPublication, Track } from "livekit-client";
import { expect, it, vi } from "vitest";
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
